import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { openLesson, openMaterial } from '../services/learning.js';
import { markRead, recordCompletions, saveWatched } from '../services/progress.js';
import { rateLimit } from '../services/rateLimit.js';
import { myTraining } from '../services/reports.js';

const REFUSALS = {
  no_video: [409, 'This lesson has no video to track.'],
  bad: [400, 'The progress report could not be read.'],
  too_fast: [422, 'That is more video than could have been watched in this time.'],
};

/** A person's own progress. What they may report on is the same rule as what they may open. */
export function progressRouter({ db, config }) {
  const router = Router();
  router.use(requireAuth);
  router.use(rateLimit(db, { name: 'progress', limit: 120, windowSeconds: 60, by: (req) => req.auth.user.id }));
  const missing = (res) => res.status(404).json({ error: 'Not found.' });
  const threshold = config.watchThresholdPercent;

  router.get('/me', async (req, res) => res.json(await myTraining(db, req.auth.user, threshold)));

  router.post('/lessons/:id/watched',async (req, res) => {
    const userId = req.auth.user.id;
    const lesson = await openLesson(db, req.auth.user, req.params.id);
    if (!lesson) return missing(res);
    const saved = await saveWatched(db, userId, lesson.version_id, req.body ?? {});
    if (saved.error) return res.status(REFUSALS[saved.error][0]).json({ error: REFUSALS[saved.error][1] });
    const { lessons } = await recordCompletions(db, userId, lesson.course_id, threshold);
    // Missing only if the lesson was unpublished while this request ran.
    return res.json({ percent: saved.percent, completed: lessons.get(lesson.lesson_id)?.completed ?? false });
  });

  router.post('/materials/:id/read', async (req, res) => {
    const row = await openMaterial(db, req.auth.user, req.params.id);
    if (!row || row.type !== 'sop') return missing(res);
    await markRead(db, req.auth.user.id, row.stored_name);
    await recordCompletions(db, req.auth.user.id, row.open_course_id, threshold);
    return res.json({ read: true });
  });

  return router;
}
