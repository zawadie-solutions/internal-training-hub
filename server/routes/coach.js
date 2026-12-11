import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  ask, cleanQuestion, cleanText, closeEscalation, coachLesson, coachOpenFor, CoachError, escalate, ESCALATION_STATUSES,
  listEscalations, openEscalationCount, replyEscalation,
} from '../services/coach.js';

const refuse = (err, res, next) => {
  if (err instanceof CoachError) return res.status(err.status).json(err.code ? { error: err.publicMessage, code: err.code } : { error: err.publicMessage });
  return next(err);
};

/**
 * The coach, for anyone who can open the lesson (plan 2026-12-10, C1, C3, C4). While it is switched off for this
 * person (AI off, AI_COACH_ENABLED false, or leads and the person is a learner) every route answers 404, as if it did
 * not exist. History is the person's own only.
 */
export function coachRouter({ db, config, ai }) {
  const router = Router();
  router.use(requireAuth, (req, res, next) => (coachOpenFor(config, ai, req.auth.user) ? next() : res.status(404).json({ error: 'Not found.' })));

  router.get('/lessons/:id', async (req, res) => {
    const result = await coachLesson(db, config, req.auth.user, req.params.id);
    if (!result) return res.status(404).json({ error: 'Not found.' });
    return res.json(result);
  });

  router.post('/lessons/:id/ask', async (req, res, next) => {
    const { text, error } = cleanQuestion(req.body?.question);
    if (error) return res.status(400).json({ error });
    try {
      return res.json(await ask(db, { config, ai }, req.auth.user, req.params.id, text));
    } catch (err) { return refuse(err, res, next); }
  });

  router.post('/messages/:id/escalate', async (req, res, next) => {
    try {
      return res.status(201).json({ escalation: await escalate(db, req.auth.user, req.params.id) });
    } catch (err) { return refuse(err, res, next); }
  });

  return router;
}

/**
 * Questions sent on from the coach, for team leads (courses of teams they lead) and admins (all). Learners 403;
 * one a lead may not manage 404. Not tied to the coach switch, so questions already sent can still be answered.
 */
export function escalationsRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  router.get('/', async (req, res) => {
    // ?count=1: only { openCount }, for the sidebar badge.
    if (req.query.count === '1') return res.json({ openCount: await openEscalationCount(db, req.auth.user) });
    const status = req.query.status;
    if (status !== undefined && !ESCALATION_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Status must be open, answered or closed.' });
    }
    return res.json(await listEscalations(db, req.auth.user, status));
  });

  router.post('/:id/reply', async (req, res, next) => {
    const { text, error } = cleanText(req.body?.reply, { required: true });
    if (error) return res.status(400).json({ error });
    try {
      return res.json({ escalation: await replyEscalation(db, req.auth.user, req.params.id, text) });
    } catch (err) { return refuse(err, res, next); }
  });

  router.post('/:id/close', async (req, res, next) => {
    const { text, error } = cleanText(req.body?.note, { required: false });
    if (error) return res.status(400).json({ error });
    try {
      return res.json({ escalation: await closeEscalation(db, req.auth.user, req.params.id, text) });
    } catch (err) { return refuse(err, res, next); }
  });

  return router;
}
