import { enqueue } from '../jobs.js';
import { normalizeAsset } from '../video/mux.js';
import { DELETING_MESSAGE, notBeingDeleted } from './videoRemoval.js';

const STATE_ORDER = { uploading: 0, processing: 1, ready: 2, errored: 2 };

async function findVideos(db, { passthrough, assetId, uploadId }) {
  const rows = await db.query(
    `SELECT id, status, transcript_status, mux_track_id, transcript_checked_at, error_message FROM videos
     WHERE id = ? OR (? IS NOT NULL AND mux_asset_id = ?) OR (? IS NOT NULL AND mux_upload_id = ?)`,
    [Number(passthrough) || 0, assetId ?? null, assetId ?? null, uploadId ?? null, uploadId ?? null]);
  return rows;
}

/** One normalized asset (from a webhook or from the reconcile job) applied to every video row that holds it. */
export async function applyAsset(db, asset) {
  const rows = await findVideos(db, { passthrough: asset.passthrough, assetId: asset.id, uploadId: asset.uploadId });
  const captionTrack = asset.tracks.find((t) => t.type === 'text' && t.textSource === 'generated_vod') ?? null;
  for (const row of rows) {
    if (row.error_message === DELETING_MESSAGE) continue;     // being deleted: a late event must not bring it back
    const next = asset.status === 'ready' ? 'ready' : asset.status === 'errored' ? 'errored' : 'processing';
    // An earlier state never overwrites a later one (events can arrive out of order).
    const status = STATE_ORDER[next] >= STATE_ORDER[row.status] ? next : row.status;
    // The guard repeats the check above: a deletion may have marked the row since it was read.
    const updated = await db.query(
      `UPDATE videos SET mux_asset_id = ?, mux_playback_id = COALESCE(?, mux_playback_id),
         duration_seconds = COALESCE(?, duration_seconds), status = ?, error_message = ? WHERE id = ? AND ${notBeingDeleted()}`,
      [asset.id, asset.playbackId, asset.durationSeconds, status, status === 'errored' ? asset.errorMessage ?? 'Mux could not process this video.' : null, row.id, DELETING_MESSAGE]);
    if (!updated.affectedRows) continue;                      // matched nothing: marked (or deleted) meanwhile
    if (status === 'ready' && captionTrack && row.transcript_status !== 'ready') {
      const ready = captionTrack.status === 'ready';
      // Already pending on this very track: its job exists (or the last failure would have set 'failed'), so queue nothing.
      const sameTrack = ready && row.transcript_status === 'pending' && row.mux_track_id === captionTrack.id;
      await db.query("UPDATE videos SET transcript_status = 'pending', mux_track_id = COALESCE(?, mux_track_id) WHERE id = ?", [ready ? captionTrack.id : null, row.id]);
      if (ready && !sameTrack) await enqueue(db, 'fetch_transcript', { videoId: row.id });
    }
  }
  return rows.length;
}

async function applyTrackReady(db, track) {
  if (track.text_source !== 'generated_vod') return 0;
  const rows = await db.query("SELECT id, transcript_status, mux_track_id FROM videos WHERE mux_asset_id = ?", [track.asset_id]);
  for (const row of rows) {
    if (row.transcript_status === 'ready') continue;
    if (row.transcript_status === 'pending' && row.mux_track_id === track.id) continue; // job already queued for this track
    await db.query("UPDATE videos SET mux_track_id = ?, transcript_status = 'pending' WHERE id = ?", [track.id, row.id]);
    await enqueue(db, 'fetch_transcript', { videoId: row.id });
  }
  return rows.length;
}

/** Quick database work only: this runs inside the webhook request. */
export async function handleMuxEvent(db, event) {
  const data = event.data ?? {};
  switch (event.type) {
    case 'video.upload.asset_created': {
      const rows = await findVideos(db, { passthrough: data.new_asset_settings?.passthrough, uploadId: data.id });
      for (const row of rows) {
        const moved = row.status === 'uploading'
          && (await db.query(`UPDATE videos SET mux_asset_id = ?, status = 'processing' WHERE id = ? AND ${notBeingDeleted()}`, [data.asset_id, row.id, DELETING_MESSAGE])).affectedRows;
        // A row marked meanwhile keeps its state but still learns its asset, so that deleting it again removes the asset.
        if (!moved) await db.query('UPDATE videos SET mux_asset_id = COALESCE(mux_asset_id, ?) WHERE id = ?', [data.asset_id, row.id]);
      }
      return rows.length ? 'applied' : 'ignored';
    }
    case 'video.asset.ready':
    case 'video.asset.errored':
      return (await applyAsset(db, normalizeAsset(data))) ? 'applied' : 'ignored';
    case 'video.asset.track.ready':
      return (await applyTrackReady(db, data)) ? 'applied' : 'ignored';
    default:
      return 'ignored';
  }
}
