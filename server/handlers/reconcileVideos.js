import { enqueue } from '../jobs.js';
import { applyAsset } from '../services/videoEvents.js';
import { DELETING_MESSAGE, notBeingDeleted } from '../services/videoRemoval.js';

const STUCK_AFTER_MINUTES = 10;
const NO_CAPTIONS_AFTER_HOURS = 24;    // a ready video that still has no generated caption track by then will not get one
const PER_RUN = 20;                    // Mux rate limits: never sweep the whole table in one go

/** Repairs videos whose Mux events were missed. Per-video failures are logged without secrets and skipped. */
export function reconcileVideosHandler({ video }) {
  return async (_payload, { db }) => {
    const rows = await db.query(
      `SELECT id, mux_upload_id, mux_asset_id, mux_track_id, status, transcript_status, created_at < UTC_TIMESTAMP(3) - INTERVAL ? HOUR AS old FROM videos
       WHERE updated_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE
         AND (status IN ('uploading', 'processing') OR (status = 'ready' AND transcript_status = 'pending'))
       ORDER BY updated_at LIMIT ${PER_RUN}`, [NO_CAPTIONS_AFTER_HOURS, STUCK_AFTER_MINUTES]);
    for (const row of rows) {
      try {
        await examine(db, video, row);
      } catch (err) {
        console.error(`[reconcile] video ${row.id} skipped: ${String(err.message).slice(0, 200)}`);
      }
      // Whatever happened, this video goes to the back of the queue so it cannot block the window for the others.
      await db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.id]);
    }
  };
}

// A deletion may have marked the row while Mux was being asked: that marker is never overwritten.
const markErrored = (db, id, message) => db.query(
  `UPDATE videos SET status = 'errored', error_message = ? WHERE id = ? AND ${notBeingDeleted()}`, [message, id, DELETING_MESSAGE]);

async function examine(db, video, row) {
  let assetId = row.mux_asset_id;
  if (!assetId && row.mux_upload_id) {
    const upload = await video.getUpload(row.mux_upload_id);
    if (!upload) {
      await markErrored(db, row.id, 'Mux no longer has this upload. Upload the video again.');
      return;
    }
    if (upload.status === 'asset_created' && upload.assetId) assetId = upload.assetId;
    else if (['errored', 'cancelled', 'timed_out'].includes(upload.status)) {
      await markErrored(db, row.id, upload.status === 'timed_out' ? 'The upload did not finish in time. Upload the video again.' : 'The upload did not complete. Upload the video again.');
      return;
    } else return;                                           // still waiting: nothing to repair
  }
  if (!assetId) return;
  const asset = await video.getAsset(assetId);
  if (!asset) {
    await markErrored(db, row.id, 'Mux no longer has this video. Upload it again.');
    return;
  }
  await applyAsset(db, { ...asset, passthrough: asset.passthrough ?? String(row.id) });
  if (row.status === 'ready' && row.transcript_status === 'pending' && row.mux_track_id) {
    // The caption track is known and the video has been pending for the whole stuck window: if no fetch_transcript job
    // is open for it (queued or running), the job was lost. Queue it again, never a second one while one is open.
    const open = await db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript' AND status IN ('queued', 'running') AND payload = ? LIMIT 1", [JSON.stringify({ videoId: row.id })]);
    if (!open.length) await enqueue(db, 'fetch_transcript', { videoId: row.id });
  }
  if (row.status === 'ready' && row.transcript_status === 'pending' && Number(row.old)) {
    // Still no generated caption track a day later: show the failure and the retry button instead of waiting forever.
    await db.query(
      "UPDATE videos SET transcript_status = 'failed' WHERE id = ? AND status = 'ready' AND transcript_status = 'pending' AND mux_track_id IS NULL",
      [row.id]);
  }
}
