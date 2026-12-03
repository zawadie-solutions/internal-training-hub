import { createPrivateKey, createSign } from 'node:crypto';
import Mux from '@mux/ts';

export class VideoUnavailable extends Error {
  constructor() {
    super('Video is not set up on this server.');
    this.publicMessage = 'Video is not set up on this server.';
    this.status = 503;
  }
}

export class VideoServiceError extends Error {
  constructor(status, publicMessage, cause) {
    super(cause?.message ?? publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

/** Turns anything Mux throws into an error that is safe to show. The original message is kept for the log only. */
function mapError(err) {
  if (err instanceof VideoServiceError || err instanceof VideoUnavailable) return err;
  const status = err?.status;
  const text = String(err?.message ?? '');
  if (status === 429) return new VideoServiceError(503, 'The video service is busy. Try again in a minute.', err);
  if (status === 401 || status === 403) return new VideoServiceError(502, 'The video service rejected our credentials. Tell an administrator.', err);
  if (status === 402 || /limit|quota|maximum number|plan/i.test(text)) {
    return new VideoServiceError(409, 'The video plan\'s limit has been reached. Delete an unused video or ask an administrator to change the Mux plan.', err);
  }
  return new VideoServiceError(502, 'The video service could not be reached. Try again shortly.', err);
}

export function normalizeAsset(asset) {
  const signed = (asset.playback_ids ?? []).find((p) => p.policy === 'signed');
  return {
    id: asset.id,
    status: asset.status,
    passthrough: asset.passthrough ?? null,
    uploadId: asset.upload_id ?? null,
    durationSeconds: asset.duration ?? null,
    playbackId: signed?.id ?? null,
    errorMessage: asset.errors?.messages?.length ? asset.errors.messages.join('; ').slice(0, 500) : null,
    tracks: (asset.tracks ?? []).map((t) => ({ id: t.id, type: t.type, status: t.status ?? null, textSource: t.text_source ?? null })),
  };
}

const unavailable = () => {
  const refuse = async () => { throw new VideoUnavailable(); };
  return { available: false, createUpload: refuse, getUpload: refuse, cancelUpload: refuse, getAsset: refuse, deleteAsset: refuse,
    verifyWebhook: refuse, signPlayback: refuse, transcriptUrl: refuse };
};

export function createMuxVideo(config, { client } = {}) {
  if (!config.mux) return unavailable();
  const { tokenId, tokenSecret, webhookSecret, signingKeyId, signingPrivateKey, testAssets } = config.mux;
  const mux = client ?? new Mux({ tokenId, tokenSecret, webhookSecret });
  const call = async (work) => { try { return await work(); } catch (err) { throw mapError(err); } };
  const gone = (err) => err?.status === 404;
  // Signed playback: "Expiry is the video length plus 1 hour, at least 2 hours."
  // @mux/ts 16.4 writes the key ID into the token payload and leaves it out of the header, while Mux's documented
  // token (and the older SDK) carries it in the header. Signing here with node:crypto puts it in both places.
  const privateKey = createPrivateKey(signingPrivateKey.trim().startsWith('-----BEGIN')
    ? signingPrivateKey
    : Buffer.from(signingPrivateKey, 'base64').toString('utf8'));
  const AUDIENCE = { video: 'v', thumbnail: 't', storyboard: 's' };
  const sign = (playbackId, durationSeconds, type) => {
    const length = Number(durationSeconds);
    const hours = Math.max(2, Math.ceil(((Number.isFinite(length) ? length : 0) + 3600) / 3600));
    const exp = Math.floor(Date.now() / 1000) + hours * 3600;
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: signingKeyId })}.${encode({ sub: playbackId, aud: AUDIENCE[type], exp, kid: signingKeyId })}`;
    return `${input}.${createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url')}`;
  };

  return {
    available: true,

    createUpload: ({ videoId, corsOrigin }) => call(async () => {
      const upload = await mux.video.uploads.create({
        cors_origin: corsOrigin,
        ...(testAssets ? { test: true } : {}),
        new_asset_settings: {
          playback_policies: ['signed'],
          video_quality: 'basic',
          max_resolution_tier: '1080p',
          passthrough: String(videoId),
          inputs: [{ generated_subtitles: [{ language_code: 'en', name: 'English' }] }],
        },
      });
      return { uploadId: upload.id, url: upload.url };
    }),

    getUpload: (uploadId) => call(async () => {
      try {
        const upload = await mux.video.uploads.retrieve(uploadId);
        return { id: upload.id, status: upload.status, assetId: upload.asset_id ?? null, url: upload.url ?? null };
      } catch (err) { if (gone(err)) return null; throw err; }   // an upload Mux does not know (other environment, purged)
    }),

    // Only a waiting upload can be cancelled: 400 (not waiting), 404 (gone) and 409 (already cancelled) mean there is nothing to do.
    // Everything else (credentials, 429, network) is a real failure and goes through the usual error mapping.
    cancelUpload: (uploadId) => call(async () => {
      try { await mux.video.uploads.cancel(uploadId); } catch (err) { if (![400, 404, 409].includes(err?.status)) throw err; }
    }),

    getAsset: (assetId) => call(async () => {
      try { return normalizeAsset(await mux.video.assets.retrieve(assetId)); } catch (err) { if (gone(err)) return null; throw err; }
    }),

    deleteAsset: (assetId) => call(async () => {
      try { await mux.video.assets.delete(assetId); } catch (err) { if (!gone(err)) throw err; }
    }),

    // The raw body, not parsed JSON: the signature covers the exact bytes. Any failure is a refusal, never a Mux outage.
    verifyWebhook: (rawBody, headers) => mux.webhooks.unwrap(rawBody, headers, webhookSecret),

    signPlayback: (playbackId, durationSeconds) => call(async () => {
      return {
        playback: sign(playbackId, durationSeconds, 'video'),
        thumbnail: sign(playbackId, durationSeconds, 'thumbnail'),
        storyboard: sign(playbackId, durationSeconds, 'storyboard'),
      };
    }),

    transcriptUrl: (playbackId, trackId) => call(async () => {
      const token = sign(playbackId, 0, 'video');
      return `https://stream.mux.com/${playbackId}/text/${trackId}.vtt?token=${token}`;
    }),
  };
}
