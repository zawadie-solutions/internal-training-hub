import { MAX_RETRIES } from '../jobs.js';
import { parseVtt } from '../video/vtt.js';

export function fetchTranscriptHandler({ video, fetchFn = fetch }) {
  return async (payload, { db, attempt = 1 }) => {
    const [row] = await db.query(
      'SELECT id, mux_playback_id, mux_track_id, transcript_checked_at FROM videos WHERE id = ?', [payload.videoId]);
    if (!row) return;                                              // deleted since it was queued
    // A lead who has corrected or checked the text keeps it: a late retry must not overwrite their work.
    if (row.transcript_checked_at) return;
    try {
      if (!row.mux_playback_id || !row.mux_track_id) throw new Error('This video has no caption track yet.');
      const response = await fetchFn(await video.transcriptUrl(row.mux_playback_id, row.mux_track_id));
      if (!response.ok) throw new Error(`Transcript download failed (${response.status}).`);
      const segments = parseVtt(await response.text());
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM transcript_segments WHERE video_id = ?', [row.id]);
        for (const [index, s] of segments.entries()) {
          await tx.query('INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)',
            [row.id, index + 1, s.startMs, s.endMs, s.text.slice(0, 2000)]);
        }
        await tx.query("UPDATE videos SET transcript_status = 'ready' WHERE id = ?", [row.id]);
      });
    } catch (err) {
      if (attempt > MAX_RETRIES) await db.query("UPDATE videos SET transcript_status = 'failed' WHERE id = ?", [row.id]);
      // The message is stored on the job and logged: it must name no token or URL.
      throw new Error(String(err.message).replace(/https?:\/\/\S+/g, '[address]'));
    }
  };
}
