import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { toId } from '../validate.js';
import { VideoServiceError } from '../video/mux.js';

export function playbackRouter({ db, video }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  router.get('/:id/playback', loadAccess('lesson'), async (req, res) => {
    if (!video.available) return res.status(503).json({ error: 'Video is not set up on this server.' });
    const { lessonId } = req.access;

    let version;
    if (req.query.versionId !== undefined) {
      const id = toId(req.query.versionId);
      [version] = id ? await db.query('SELECT id FROM lesson_versions WHERE id = ? AND lesson_id = ?', [id, lessonId]) : [];
      if (!version) return res.status(404).json({ error: 'Not found.' });
    } else {
      [version] = await db.query(
        `SELECT v.id FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id WHERE v.lesson_id = ?
         ORDER BY (v.id = l.published_version_id) DESC, (v.status IN ('draft', 'in_review')) DESC, v.version_no DESC LIMIT 1`, [lessonId]);
    }
    if (!version) return res.status(409).json({ error: 'The video is not ready yet.' });

    const [row] = await db.query('SELECT status, mux_playback_id, duration_seconds FROM videos WHERE lesson_version_id = ?', [version.id]);
    if (!row || row.status !== 'ready' || !row.mux_playback_id) return res.status(409).json({ error: 'The video is not ready yet.' });

    const durationSeconds = row.duration_seconds === null ? 0 : Number(row.duration_seconds);
    let tokens;
    try {
      tokens = await video.signPlayback(row.mux_playback_id, durationSeconds);
    } catch (err) {
      // Rebuilt without the original error so neither the playback ID nor a token can reach the logs.
      throw new VideoServiceError(502, 'The video service could not sign the playback. Try again shortly.');
    }
    res.set('Cache-Control', 'no-store');
    return res.json({ versionId: version.id, playbackId: row.mux_playback_id, durationSeconds, tokens });
  });

  return router;
}
