import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { openLesson, openMaterial, today } from '../services/learning.js';
import { markRead, recordCompletions, saveWatched } from '../services/progress.js';
import { rateLimit } from '../services/rateLimit.js';
import { myTraining, overview, report, reportCsv, STATUSES, teamProgress } from '../services/reports.js';
import { toId } from '../validate.js';

const REFUSALS = {
  no_video: [409, 'This lesson has no video to track.'],
  bad: [400, 'The progress report could not be read.'],
  too_fast: [422, 'That is more video than could have been watched in this time.'],
};

const managers = requireRole('admin', 'team_lead');

/** Returns the report filters, or null when one is not understood. An empty one is no filter. */
function readFilters({ teamId, courseId, status, q }) {
  const filters = {};
  if (teamId) { filters.teamId = toId(teamId); if (!filters.teamId) return null; }
  if (courseId) { filters.courseId = toId(courseId); if (!filters.courseId) return null; }
  // 'optional' is last and never appears in a report (N6).
  if (status) { if (!STATUSES.slice(0, -1).includes(status)) return null; filters.status = status; }
  if (q) { if (typeof q !== 'string' || q.length > 100) return null; filters.q = q.trim(); }
  return filters;
}
const badFilter = (res) => res.status(400).json({ error: 'That filter was not understood.' });

/**
 * A person's own progress, and the reports built from everyone's. What a person may report on is the same rule as what
 * they may open; who sees whose figures is decided in services/reports.js (N1).
 */
export function progressRouter({ db, config }) {
  const router = Router();
  router.use(requireAuth);
  router.use(rateLimit(db, { name: 'progress', limit: 120, windowSeconds: 60, by: (req) => req.auth.user.id }));
  const missing = (res) => res.status(404).json({ error: 'Not found.' });
  const threshold = config.watchThresholdPercent;

  router.get('/me', async (req, res) => res.json(await myTraining(db, req.auth.user, threshold)));

  router.get('/teams', async (req, res) => res.json(await teamProgress(db, req.auth.user, threshold)));
  router.get('/overview', managers, async (req, res) => res.json(await overview(db, req.auth.user, threshold)));
  router.get('/report', managers, async (req, res) => {
    const filters = readFilters(req.query);
    return filters ? res.json(await report(db, req.auth.user, filters, threshold)) : badFilter(res);
  });
  router.get('/report.csv', requireRole('admin'), async (req, res) => {
    const filters = readFilters(req.query);
    if (!filters) return badFilter(res);
    // The headers are set only once there is a file, so that an error is not saved as one.
    const file = await reportCsv(db, req.auth.user, filters, threshold);
    res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="training-progress-${today()}.csv"` });
    return res.type('text/csv').send(file);
  });

  router.post('/lessons/:id/watched', async (req, res) => {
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
