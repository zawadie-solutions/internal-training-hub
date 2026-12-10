import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { learnCourse, learnLesson, learnQuiz, learnTranscript, openCourses, openLesson, openMaterial, takeQuiz } from '../services/learning.js';
import { sendMaterial } from '../services/materialFiles.js';
import { sendPlayback } from '../services/playbackTokens.js';

/**
 * Endpoints for taking training. Every role; what each person may open is decided in services/learning.js.
 * The reads change nothing a person sends: the course, lesson and quiz reads only keep completions the person has
 * already earned. The one write is a quiz attempt (Q7, Q8): retries are free and not throttled, and the best counts.
 */
export function learnRouter({ db, config, video }) {
  const router = Router();
  router.use(requireAuth);
  const missing = (res) => res.status(404).json({ error: 'Not found.' });
  const answer = (res, found) => (found ? res.json(found) : missing(res));

  const threshold = config.watchThresholdPercent;
  router.get('/courses', async (req, res) => res.json({ courses: await openCourses(db, req.auth.user, threshold) }));
  router.get('/courses/:id', async (req, res) => answer(res, await learnCourse(db, req.auth.user, req.params.id, threshold)));
  router.get('/lessons/:id', async (req, res) => answer(res, await learnLesson(db, req.auth.user, req.params.id, threshold)));

  router.get('/lessons/:id/quiz', async (req, res) => answer(res, await learnQuiz(db, req.auth.user, req.params.id, threshold)));
  router.post('/lessons/:id/quiz/attempts', async (req, res) => {
    const result = await takeQuiz(db, req.auth.user, req.params.id, req.body?.answers, threshold);
    if (!result) return missing(res);
    if (result.error === 'locked' || result.error === 'changed') return res.status(409).json({ error: result.message, code: result.error });
    if (result.error) return res.status(400).json({ error: result.message });
    return res.status(201).json(result);
  });

  router.get('/lessons/:id/transcript', async (req, res) => answer(res, await learnTranscript(db, req.auth.user, req.params.id)));

  router.get('/lessons/:id/playback', async (req, res) => {
    const lesson = await openLesson(db, req.auth.user, req.params.id);
    if (!lesson) return missing(res);
    if (!video.available) return res.status(503).json({ error: 'Video is not set up on this server.' });
    return sendPlayback(res, { db, video }, lesson.version_id);      // always the published version
  });

  // SOPs are read on screen only (FR-DOC-01): the reader address serves them, the download address screenshots only.
  const learnerFile = (type, { reader = false } = {}) => async (req, res) => {
    // The reader asks with a header, so that opening the address in a browser tab gives nothing.
    if (reader && req.get('X-ITH-Reader') !== '1') return missing(res);
    const row = await openMaterial(db, req.auth.user, req.params.id);
    return row && row.type === type ? sendMaterial(res, config.uploadDir, row, { reader }) : missing(res);
  };
  router.get('/materials/:id/view', learnerFile('sop', { reader: true }));
  router.get('/materials/:id/download', learnerFile('screenshot'));

  return router;
}
