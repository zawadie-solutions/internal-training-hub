import { AiError } from '../ai/provider.js';
import { enqueue } from '../jobs.js';
import { assessAnswer, failAnswer } from '../services/checkpoints.js';

// Runs of the job that may call the AI while the service is busy (after 1, then 5 minutes), as for drafts.
export const ASSESS_RUNS = 3;
// While the month's AI budget is used up, the answer waits and is looked at again this much later.
export const BUDGET_WAIT_SECONDS = 6 * 3600;

const stopped = (err) => err instanceof AiError && (err.outcome === 'budget' || err.outcome === 'quota');

/**
 * The assess_checkpoint job (plan 2026-12-10, C5): assesses an answer saved as pending because the AI was unavailable
 * or the budget was used up. It makes no further coach request (the answer used one). With the budget still used up it
 * queues itself again for later; when the AI stays busy or is turned off, the answer fails and the learner answers again.
 */
export function assessCheckpointHandler({ ai }) {
  return async (payload, { db, attempt = 1 }) => {
    const answerId = payload.answerId;
    const [row] = await db.query('SELECT status FROM checkpoint_answers WHERE id = ?', [answerId]);
    if (row?.status !== 'pending') return;                                // assessed, failed or deleted meanwhile
    if (!ai?.available) return failAnswer(db, answerId);
    const later = () => enqueue(db, 'assess_checkpoint', { answerId }, { delaySeconds: BUDGET_WAIT_SECONDS });
    if (await ai.budgetUsed(db)) return later();
    try {
      await assessAnswer(db, ai, answerId);
    } catch (err) {
      if (stopped(err)) return later();
      if (err instanceof AiError && err.transient && attempt < ASSESS_RUNS) throw new Error(`Checkpoint answer not assessed yet: ${err.outcome}`);
      if (!(err instanceof AiError)) console.error(`[worker] checkpoint answer ${answerId} not assessed: ${err.message}`);
      return failAnswer(db, answerId);
    }
    return undefined;
  };
}
