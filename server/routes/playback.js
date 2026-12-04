import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { sendPlayback } from '../services/playbackTokens.js';
import { toId } from '../validate.js';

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
    return sendPlayback(res, { db, video }, version.id);
  });

  return router;
}
