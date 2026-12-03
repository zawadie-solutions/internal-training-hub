import { applyAsset } from '../services/videoEvents.js';

const STUCK_AFTER_MINUTES = 10;
const PER_RUN = 20;                    // Mux rate limits: never sweep the whole table in one go

/** Repairs videos whose Mux events were missed. Per-video failures are logged without secrets and skipped. */
export function reconcileVideosHandler({ video }) {
  return async (_payload, { db }) => {
    const rows = await db.query(
      `SELECT id, mux_upload_id, mux_asset_id, status, transcript_status FROM videos
       WHERE updated_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE
         AND (status IN ('uploading', 'processing') OR (status = 'ready' AND transcript_status = 'pending'))
       ORDER BY updated_at LIMIT ${PER_RUN}`, [STUCK_AFTER_MINUTES]);
    for (const row of rows) {
      try {
        let assetId = row.mux_asset_id;
        if (!assetId && row.mux_upload_id) {
          const upload = await video.getUpload(row.mux_upload_id);
          if (upload.status === 'asset_created' && upload.assetId) assetId = upload.assetId;
          else if (['errored', 'cancelled', 'timed_out'].includes(upload.status)) {
            await db.query("UPDATE videos SET status = 'errored', error_message = ? WHERE id = ?",
              [upload.status === 'timed_out' ? 'The upload did not finish in time. Upload the video again.' : 'The upload did not complete. Upload the video again.', row.id]);
            continue;
          } else continue;                                       // still waiting: nothing to repair
        }
        if (!assetId) continue;
        const asset = await video.getAsset(assetId);
        if (!asset) {
          await db.query("UPDATE videos SET status = 'errored', error_message = 'Mux no longer has this video. Upload it again.' WHERE id = ?", [row.id]);
          continue;
        }
        await applyAsset(db, { ...asset, passthrough: asset.passthrough ?? String(row.id) });
      } catch (err) {
        console.error(`[reconcile] video ${row.id} skipped: ${String(err.message).slice(0, 200)}`);
      }
    }
  };
}
