import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { createMuxVideo, normalizeAsset, VideoServiceError, VideoUnavailable } from '../server/video/mux.js';
import { testConfig } from './helpers/config.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateB64 = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64');
const mux = (over = {}) => ({
  tokenId: 'id', tokenSecret: 'secret', webhookSecret: 'whsec_test', signingKeyId: 'key_1', signingPrivateKey: privateB64, testAssets: false, ...over,
});
const config = (over) => testConfig({ mux: mux(over), appUrl: 'https://training.example.com' });

const decode = (jwt) => {
  const [h, p, s] = jwt.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')), signed: `${h}.${p}`, signature: Buffer.from(s, 'base64url') };
};

describe('without Mux settings', () => {
  test('the adapter says it is unavailable and every call throws VideoUnavailable', async () => {
    const video = createMuxVideo(testConfig({ mux: null }));
    expect(video.available).toBe(false);
    await expect(video.createUpload({ videoId: 1, corsOrigin: 'x' })).rejects.toThrow(VideoUnavailable);
    await expect(video.deleteAsset('a')).rejects.toThrow(VideoUnavailable);
    await expect(video.signPlayback('p', 10)).rejects.toThrow(VideoUnavailable);
  });
});

describe('direct upload (spec section 8)', () => {
  const makeClient = () => ({ video: { uploads: { create: vi.fn(async () => ({ id: 'up_1', url: 'https://storage.googleapis.com/upload-1' })) } } });

  test('asks Mux for a signed, basic, 1080p upload with English captions and the video row as passthrough', async () => {
    const client = makeClient();
    const video = createMuxVideo(config(), { client });
    const result = await video.createUpload({ videoId: 42, corsOrigin: 'https://training.example.com' });
    expect(result).toEqual({ uploadId: 'up_1', url: 'https://storage.googleapis.com/upload-1' });
    expect(client.video.uploads.create).toHaveBeenCalledWith({
      cors_origin: 'https://training.example.com',
      new_asset_settings: {
        playback_policies: ['signed'], video_quality: 'basic', max_resolution_tier: '1080p', passthrough: '42',
        inputs: [{ generated_subtitles: [{ language_code: 'en', name: 'English' }] }],
      },
    });
  });

  test('adds test: true only when test assets are switched on', async () => {
    const client = makeClient();
    await createMuxVideo(config({ testAssets: true }), { client }).createUpload({ videoId: 1, corsOrigin: 'http://localhost:3000' });
    expect(client.video.uploads.create.mock.calls[0][0].test).toBe(true);
  });

  test('never creates a public playback policy', async () => {
    const client = makeClient();
    await createMuxVideo(config(), { client }).createUpload({ videoId: 1, corsOrigin: 'x' });
    expect(JSON.stringify(client.video.uploads.create.mock.calls[0][0])).not.toContain('public');
  });
});

describe('Mux errors become safe messages', () => {
  const failing = (status, message = 'boom') => ({ video: { uploads: { create: async () => { throw Object.assign(new Error(message), { status }); } } } });
  const attempt = (client) => createMuxVideo(config(), { client }).createUpload({ videoId: 1, corsOrigin: 'x' }).catch((e) => e);

  test.each([
    [429, 503, /busy/i],
    [401, 502, /credentials/i],
    [402, 409, /limit/i],
    [500, 502, /could not be reached|unavailable/i],
  ])('a Mux %i answer becomes %i with a message that names no secret', async (muxStatus, status, message) => {
    const error = await attempt(failing(muxStatus, 'token abc123 invalid'));
    expect(error).toBeInstanceOf(VideoServiceError);
    expect(error.status).toBe(status);
    expect(error.publicMessage).toMatch(message);
    expect(error.publicMessage).not.toContain('abc123');
  });

  test('an answer that talks about a plan limit is reported as a limit', async () => {
    const error = await attempt(failing(400, 'You have reached the maximum number of assets for your plan'));
    expect(error.status).toBe(409);
    expect(error.publicMessage).toMatch(/limit/i);
  });
});

describe('assets, uploads and deletion', () => {
  test('normalizeAsset reduces an SDK asset to what the app stores', () => {
    const asset = normalizeAsset({
      id: 'as_1', status: 'ready', passthrough: '42', upload_id: 'up_1', duration: 61.5,
      playback_ids: [{ id: 'pb_1', policy: 'signed' }],
      tracks: [{ id: 'tr_a', type: 'audio', status: 'ready' }, { id: 'tr_t', type: 'text', status: 'ready', text_source: 'generated_vod' }],
    });
    expect(asset).toEqual({
      id: 'as_1', status: 'ready', passthrough: '42', uploadId: 'up_1', durationSeconds: 61.5, playbackId: 'pb_1', errorMessage: null,
      tracks: [{ id: 'tr_a', type: 'audio', status: 'ready', textSource: null }, { id: 'tr_t', type: 'text', status: 'ready', textSource: 'generated_vod' }],
    });
  });

  test('normalizeAsset ignores a public playback ID and reads error messages', () => {
    const asset = normalizeAsset({ id: 'as_2', status: 'errored', playback_ids: [{ id: 'pub', policy: 'public' }], errors: { type: 'invalid_input', messages: ['Could not read the file', 'Bad codec'] } });
    expect(asset.playbackId).toBeNull();
    expect(asset.errorMessage).toBe('Could not read the file; Bad codec');
  });

  test('getAsset returns null for a missing asset, deleteAsset tolerates one', async () => {
    const client = { video: { assets: {
      retrieve: vi.fn(async () => { throw Object.assign(new Error('not found'), { status: 404 }); }),
      delete: vi.fn(async () => { throw Object.assign(new Error('not found'), { status: 404 }); }),
    } } };
    const video = createMuxVideo(config(), { client });
    expect(await video.getAsset('gone')).toBeNull();
    await expect(video.deleteAsset('gone')).resolves.toBeUndefined();
  });

  test('getUpload returns null for an upload Mux does not know, and still surfaces other failures (FR-VID-01)', async () => {
    const retrieving = (error) => createMuxVideo(config(), { client: { video: { uploads: { retrieve: vi.fn(async () => { throw error; }) } } } }).getUpload('up_gone');
    await expect(retrieving(Object.assign(new Error('not found'), { status: 404 }))).resolves.toBeNull();
    await expect(retrieving(Object.assign(new Error('x'), { status: 401 }))).rejects.toMatchObject({ status: 502 });
  });

  test('cancelUpload ignores an upload that already finished', async () => {
    const client = { video: { uploads: { cancel: vi.fn(async () => { throw Object.assign(new Error('not waiting'), { status: 400 }); }) } } };
    await expect(createMuxVideo(config(), { client }).cancelUpload('up_1')).resolves.toBeUndefined();
  });

  test('cancelUpload swallows only 400, 404 and 409, and surfaces credentials, rate-limit and network failures', async () => {
    const failing = (error) => createMuxVideo(config(), { client: { video: { uploads: { cancel: vi.fn(async () => { throw error; }) } } } }).cancelUpload('up_1');
    for (const status of [400, 404, 409]) await expect(failing(Object.assign(new Error('x'), { status }))).resolves.toBeUndefined();
    await expect(failing(Object.assign(new Error('x'), { status: 401 }))).rejects.toMatchObject({ status: 502, publicMessage: expect.stringMatching(/credentials/) });
    await expect(failing(Object.assign(new Error('x'), { status: 429 }))).rejects.toMatchObject({ status: 503 });
    await expect(failing(new Error('socket hang up'))).rejects.toBeInstanceOf(VideoServiceError);
  });
});

describe('signed playback (spec section 8)', () => {
  test('signs video, thumbnail and storyboard tokens with RS256, the key ID and the playback ID', async () => {
    const video = createMuxVideo(config());
    const now = Math.floor(Date.now() / 1000);
    const tokens = await video.signPlayback('pb_1', 600);
    expect(Object.keys(tokens).sort()).toEqual(['playback', 'storyboard', 'thumbnail']);
    for (const [name, aud] of [['playback', 'v'], ['thumbnail', 't'], ['storyboard', 's']]) {
      const { header, payload, signed, signature } = decode(tokens[name]);
      expect(header).toMatchObject({ alg: 'RS256', kid: 'key_1' });
      expect(payload).toMatchObject({ sub: 'pb_1', aud });
      expect(verify('sha256', Buffer.from(signed), publicKey, signature)).toBe(true);
      expect(payload.exp).toBeGreaterThanOrEqual(now + 7200 - 5); // never under 2 hours
    }
  });

  test('expiry is the video length plus 1 hour, and at least 2 hours', async () => {
    const video = createMuxVideo(config());
    const now = Math.floor(Date.now() / 1000);
    const long = decode((await video.signPlayback('pb_1', 5 * 3600)).playback).payload.exp;
    expect(long).toBeGreaterThanOrEqual(now + 6 * 3600 - 5);
    const short = decode((await video.signPlayback('pb_1', 30)).playback).payload.exp;
    expect(short).toBeGreaterThanOrEqual(now + 2 * 3600 - 5);
    expect(short).toBeLessThan(now + 3 * 3600);
  });

  test('a missing or non-finite duration still gets a finite expiry of at least 2 hours', async () => {
    const video = createMuxVideo(config());
    const now = Math.floor(Date.now() / 1000);
    for (const bad of [null, undefined, NaN, Infinity, 'abc']) {
      const { payload } = decode((await video.signPlayback('pb_1', bad)).playback);
      expect(Number.isFinite(payload.exp)).toBe(true);
      expect(payload.exp).toBeGreaterThanOrEqual(now + 2 * 3600 - 5);
    }
  });

  test('the transcript URL is a signed .vtt address on stream.mux.com', async () => {
    const url = new URL(await createMuxVideo(config()).transcriptUrl('pb_1', 'tr_1'));
    expect(url.origin + url.pathname).toBe('https://stream.mux.com/pb_1/text/tr_1.vtt');
    const { payload } = decode(url.searchParams.get('token'));
    expect(payload).toMatchObject({ sub: 'pb_1', aud: 'v' });
  });
});

describe('webhook signature (spec section 8)', () => {
  const body = JSON.stringify({ type: 'video.asset.ready', id: 'evt_1', data: { id: 'as_1' } });
  const header = (secret, ts, text = body) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${text}`).digest('hex')}`;
  const verifyWith = (raw, signature) => createMuxVideo(config()).verifyWebhook(Buffer.from(raw), { 'mux-signature': signature });
  const nowTs = () => Math.floor(Date.now() / 1000);

  test('accepts a correctly signed raw body and returns the parsed event', async () => {
    const event = await verifyWith(body, header('whsec_test', nowTs()));
    expect(event).toMatchObject({ type: 'video.asset.ready', id: 'evt_1' });
  });

  test('refuses a wrong secret, a changed body, a missing header and an old timestamp', async () => {
    await expect(verifyWith(body, header('other_secret', nowTs()))).rejects.toThrow();
    await expect(verifyWith(`${body} `, header('whsec_test', nowTs(), body))).rejects.toThrow();
    await expect(createMuxVideo(config()).verifyWebhook(Buffer.from(body), {})).rejects.toThrow();
    await expect(verifyWith(body, header('whsec_test', nowTs() - 3600))).rejects.toThrow();
  });
});
