import { randomUUID } from 'node:crypto';
import { claim, complete, fail, recoverStale } from './jobs.js';

/**
 * The handler for a job type that is no longer used (assess_checkpoint since plan 2026-12-11, D1): jobs already queued
 * end as done without doing anything, so the worker never fails or retries them.
 */
export const retiredJob = async () => {};

export async function runWorker({ db, handlers, budgetMs = 4 * 60_000, now = Date.now }) {
  const workerId = randomUUID();
  const deadline = now() + budgetMs;
  await db.query('DELETE FROM worker_runs WHERE started_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY');
  const run = await db.query('INSERT INTO worker_runs (started_at) VALUES (UTC_TIMESTAMP(3))');
  await recoverStale(db);

  let done = 0;
  let failed = 0;
  while (now() < deadline) {
    const job = await claim(db, workerId);
    if (!job) break;
    try {
      if (!Object.hasOwn(handlers, job.type)) throw new Error(`No handler for job type "${job.type}"`);
      await handlers[job.type](job.payload, { db, attempt: job.attempts });
      await complete(db, job.id, workerId);
      done += 1;
    } catch (err) {
      await fail(db, job, workerId, err);
      failed += 1;
      console.error(`[worker] job ${job.id} (${job.type}) failed: ${err.message}`);
    }
  }

  await db.query(
    'UPDATE worker_runs SET finished_at = UTC_TIMESTAMP(3), jobs_done = ?, jobs_failed = ? WHERE id = ?',
    [done, failed, run.insertId],
  );
  return { done, failed };
}
