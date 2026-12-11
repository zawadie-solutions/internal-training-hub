import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { AI_OFF, approveQuiz, cleanQuestions, QuizError, quizDetail, saveQuestions, startDraft } from '../services/quizzes.js';
import { DraftRequiredError } from '../services/versionLock.js';
import { BUDGET_USED } from '../ai/provider.js';

/**
 * A lesson version's quiz, for the people who manage the lesson (plan 2026-12-09, Q2 to Q4). Same rule as materials:
 * learners 403, anything the person may not manage 404. Changes only on a draft, under its version lock.
 */
export function quizzesRouter({ db, ai }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  const respond = async (res, versionId) => res.json({ quiz: await quizDetail(db, versionId, ai) });
  const refuse = (err, res, next) => {
    if (err instanceof QuizError || err instanceof DraftRequiredError) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  };

  router.get('/:id/quiz', loadAccess('version'), (req, res) => respond(res, req.access.versionId));

  router.put('/:id/quiz', loadAccess('version'), async (req, res, next) => {
    const { questions, error } = cleanQuestions(req.body?.questions);
    if (error) return res.status(400).json({ error });
    try {
      await saveQuestions(db, req.access, req.auth.user.id, questions);
      return await respond(res, req.access.versionId);
    } catch (err) { return refuse(err, res, next); }
  });

  router.post('/:id/quiz/approve', loadAccess('version'), async (req, res, next) => {
    try {
      await approveQuiz(db, req.access, req.auth.user.id);
      return await respond(res, req.access.versionId);
    } catch (err) { return refuse(err, res, next); }
  });

  // AI draft (Q9, Q10): queued, answered 202; the screen polls GET until draftStatus is ready or failed.
  router.post('/:id/quiz/draft', loadAccess('version'), async (req, res, next) => {
    if (!ai?.available) return res.status(503).json({ error: AI_OFF });
    // Refused before startDraft, so it uses none of the person's daily drafts (plan 2026-12-10, C6).
    if (await ai.budgetUsed?.(db)) return res.status(503).json({ error: BUDGET_USED });
    try {
      await startDraft(db, req.access, req.auth.user.id);
      res.status(202);
      return await respond(res, req.access.versionId);
    } catch (err) { return refuse(err, res, next); }
  });

  return router;
}
