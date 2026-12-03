export class VideoLimitError extends Error {
  constructor(stored, limit) {
    super('video limit reached');
    this.status = 409;
    this.publicMessage = `Video storage is full (${stored} of ${limit}). Delete an unused draft or archived version to free space, or ask an administrator to raise the limit or change the Mux plan.`;
  }
}

/** Distinct Mux assets held by video rows, plus uploads still in progress. Versions that share an asset count once. */
export async function storedVideoCount(db) {
  const [row] = await db.query(
    `SELECT COUNT(DISTINCT COALESCE(mux_asset_id, mux_upload_id, CONCAT('row:', id))) AS n FROM videos
     WHERE mux_asset_id IS NOT NULL OR status IN ('uploading', 'processing')`);
  return Number(row.n);
}

export async function assertRoomForVideo(db, config) {
  if (config.maxStoredVideos === 0) return;
  const stored = await storedVideoCount(db);
  if (stored >= config.maxStoredVideos) throw new VideoLimitError(stored, config.maxStoredVideos);
}

export const videoJson = (row) => ({
  id: row.id,
  versionId: row.lesson_version_id,
  status: row.status,
  transcriptStatus: row.transcript_status,
  errorMessage: row.error_message ?? null,
  durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
  transcriptChecked: Boolean(row.transcript_checked_at),
});
