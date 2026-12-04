import { VideoServiceError } from '../video/mux.js';

/** Signs playback for one lesson version. The caller has already checked that the person may watch it. */
export async function sendPlayback(res, { db, video }, versionId) {
  const [row] = await db.query('SELECT status, mux_playback_id, duration_seconds FROM videos WHERE lesson_version_id = ?', [versionId]);
  if (!row || row.status !== 'ready' || !row.mux_playback_id) return res.status(409).json({ error: 'The video is not ready yet.' });
  const durationSeconds = row.duration_seconds === null ? 0 : Number(row.duration_seconds);
  let tokens;
  try {
    tokens = await video.signPlayback(row.mux_playback_id, durationSeconds);
  } catch {
    // Rebuilt without the original error so neither the playback ID nor a token can reach the logs.
    throw new VideoServiceError(502, 'The video service could not sign the playback. Try again shortly.');
  }
  res.set('Cache-Control', 'no-store');
  return res.json({ versionId, playbackId: row.mux_playback_id, durationSeconds, tokens });
}
