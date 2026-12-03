import { lockDraftVersion } from './versionLock.js';

/** The marker a video row carries while its Mux media is being deleted. Webhooks and the reconcile job leave such a row alone. */
export const DELETING_MESSAGE = 'This video is being deleted.';

/**
 * Step 1 of every video deletion: under the version lock, confirm the version is still a draft and mark its video
 * row errored. An errored video blocks publishing (video_not_ready), so a version that is submitted while Mux is being
 * called can never be published holding a dead playback ID. Returns the row, or undefined when the version has no video.
 * If Mux fails afterwards, or the final step refuses, the row stays errored: the only way on is to delete it again
 * (uploading a new video is refused while the row exists).
 */
export async function beginVideoRemoval(db, versionId) {
  return db.transaction(async (tx) => {
    await lockDraftVersion(tx, versionId);
    return markVideoDeleting(tx, versionId);
  });
}

/** Inside a transaction that already holds the version lock: marks the version's video row errored and returns it (undefined without a video). */
export async function markVideoDeleting(tx, versionId) {
  const [row] = await tx.query('SELECT id, lesson_version_id, mux_asset_id, mux_upload_id FROM videos WHERE lesson_version_id = ?', [versionId]);
  if (row) await tx.query("UPDATE videos SET status = 'errored', error_message = ? WHERE id = ?", [DELETING_MESSAGE, row.id]);
  return row;
}

/**
 * Step 2: delete the Mux media, and only what no other row refers to. A row that has an upload but no asset yet may
 * still own one (the upload finished and its event has not arrived): ask Mux before cancelling. An upload Mux no longer
 * knows (getUpload answers null) has nothing to cancel or delete. Any Mux failure throws.
 * Returns the id of the asset that was deleted, or null when none was.
 */
export async function removeMuxMedia(db, video, row) {
  let assetId = row.mux_asset_id;
  if (!assetId && row.mux_upload_id) {
    const [{ others }] = await db.query('SELECT COUNT(*) AS others FROM videos WHERE mux_upload_id = ? AND id <> ?', [row.mux_upload_id, row.id]);
    if (Number(others) > 0) return null;                              // another version shares this upload
    const upload = await video.getUpload(row.mux_upload_id);
    if (!upload) return null;                                         // Mux no longer has it: nothing to cancel
    if (upload.status === 'asset_created' && upload.assetId) assetId = upload.assetId;
    else {
      // The adapter swallows a refused cancel (400/409: the upload finished meanwhile), so look once more: an asset may exist now.
      await video.cancelUpload(row.mux_upload_id);
      const again = await video.getUpload(row.mux_upload_id);
      if (again?.status === 'asset_created' && again.assetId) assetId = again.assetId;
    }
  }
  if (!assetId) return null;
  const [{ others }] = await db.query('SELECT COUNT(*) AS others FROM videos WHERE mux_asset_id = ? AND id <> ?', [assetId, row.id]);
  if (Number(others) > 0) return null;
  await video.deleteAsset(assetId);
  return assetId;
}
