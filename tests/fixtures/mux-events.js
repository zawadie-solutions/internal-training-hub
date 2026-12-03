// Shapes follow @mux/ts 16.x resources/webhooks/webhooks.d.ts. Every event has id, type, data (BaseWebhookEvent).

// VideoUploadAssetCreatedWebhookEvent: data is WebhookDirectUpload (id, status, asset_id?, new_asset_settings?.passthrough?).
export const uploadAssetCreated = (uploadId, assetId, passthrough) => ({
  type: 'video.upload.asset_created', id: `evt_${uploadId}_created`,
  data: { id: uploadId, asset_id: assetId, status: 'asset_created', new_asset_settings: { passthrough } },
});

// VideoAssetReadyWebhookEvent: data is WebhookAsset (id, status, passthrough?, upload_id?, duration?, playback_ids?, tracks?).
export const assetReady = (assetId, { passthrough, uploadId = null, playbackId = `pb_${assetId}`, duration = 61.5, track = { id: `tr_${assetId}`, status: 'preparing' } } = {}) => ({
  type: 'video.asset.ready', id: `evt_${assetId}_ready`,
  data: { id: assetId, status: 'ready', passthrough, upload_id: uploadId, duration,
    playback_ids: [{ id: playbackId, policy: 'signed' }],
    tracks: [{ id: `au_${assetId}`, type: 'audio' }, ...(track ? [{ id: track.id, type: 'text', text_source: 'generated_vod', status: track.status }] : [])] },
});

// VideoAssetErroredWebhookEvent: data is WebhookAsset (status 'errored', errors?.type, errors?.messages?).
export const assetErrored = (assetId, passthrough, messages = ['Invalid input file']) => ({
  type: 'video.asset.errored', id: `evt_${assetId}_errored`,
  data: { id: assetId, status: 'errored', passthrough, errors: { type: 'invalid_input', messages } },
});

// VideoAssetTrackReadyWebhookEvent: data is WebhookAssetTrack (id, asset_id, type, text_source, status).
export const trackReady = (assetId, trackId = `tr_${assetId}`) => ({
  type: 'video.asset.track.ready', id: `evt_${trackId}_ready`,
  data: { id: trackId, asset_id: assetId, type: 'text', text_source: 'generated_vod', status: 'ready' },
});
