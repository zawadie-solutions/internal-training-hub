import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  addCheckpoint, answerCheckpoint, approveCheckpoint, CHECKPOINT_AI_OFF, CHECKPOINT_BUDGET_USED, checkpointDetail, CheckpointError, cleanAnswer,
  deleteCheckpoint, learnCheckpoints, startCheckpointDraft, updateCheckpoint,
} from '../services/checkpoints.js';
import { coachOpenFor } from '../services/coach.js';

const refuse = (err, res, next) => {
  if (err instanceof CheckpointError) return res.status(err.status).json(err.code ? { error: err.publicMessage, code: err.code } : { error: err.publicMessage });
  return next(err);
};

/**
 * A lesson version's checkpoints, for the people who manage the lesson (plan 2026-12-10, C5). Same rule as quizzes:
 * learners 403, anything the person may not manage 404. Changes on a draft or the published version (spec section 10).
 * Not tied to the coach switch, so leads can prepare checkpoints before learners see them (C1).
 */
export function checkpointsRouter({ db, ai }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));
  const respond = async (res, versionId, status = 200) => res.status(status).json(await checkpointDetail(db, versionId, ai));
  const change = (work, status = 200) => async (req, res, next) => {
    try {
      await work(req);
      return await respond(res, req.access.versionId, status);
    } catch (err) { return refuse(err, res, next); }
  };

  router.get('/:id/checkpoints', loadAccess('version'), (req, res) => respond(res, req.access.versionId));
  router.post('/:id/checkpoints', loadAccess('version'), change((req) => addCheckpoint(db, req.access, req.auth.user.id, req.body), 201));

  // AI draft from the transcript: queued, answered 202; the screen polls GET until draftStatus is ready or failed.
  router.post('/:id/checkpoints/draft', loadAccess('version'), async (req, res, next) => {
    if (!ai?.available) return res.status(503).json({ error: CHECKPOINT_AI_OFF });
    if (await ai.budgetUsed?.(db)) return res.status(503).json({ error: CHECKPOINT_BUDGET_USED });   // before any daily draft is used (C6)
    return change((r) => startCheckpointDraft(db, r.access, r.auth.user.id), 202)(req, res, next);
  });

  router.put('/:id/checkpoints/:checkpointId', loadAccess('version'),
    change((req) => updateCheckpoint(db, req.access, req.auth.user.id, req.params.checkpointId, req.body)));
  router.delete('/:id/checkpoints/:checkpointId', loadAccess('version'),
    change((req) => deleteCheckpoint(db, req.access, req.auth.user.id, req.params.checkpointId)));
  router.post('/:id/checkpoints/:checkpointId/approve', loadAccess('version'),
    change((req) => approveCheckpoint(db, req.access, req.auth.user.id, req.params.checkpointId)));

  return router;
}

/**
 * Checkpoints for anyone who can open the lesson (the learner rule in learning.js). Shown with the coach (C1): while it
 * is switched off for this person every route answers 404. An answer is assessed and answered, never stored (D1).
 */
export function learnCheckpointsRouter({ db, config, ai }) {
  const router = Router();
  const open = (req, res, next) => (coachOpenFor(config, ai, req.auth.user) ? next() : res.status(404).json({ error: 'Not found.' }));

  router.get('/lessons/:id/checkpoints', requireAuth, open, async (req, res) => {
    const result = await learnCheckpoints(db, config, req.auth.user, req.params.id);
    return result ? res.json(result) : res.status(404).json({ error: 'Not found.' });
  });

  router.post('/checkpoints/:id/answers', requireAuth, open, async (req, res, next) => {
    const { text, error } = cleanAnswer(req.body?.answer);
    if (error) return res.status(400).json({ error });
    try {
      return res.json(await answerCheckpoint(db, { config, ai }, req.auth.user, req.params.id, text));
    } catch (err) { return refuse(err, res, next); }
  });

  return router;
}
