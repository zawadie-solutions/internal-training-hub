import { enqueue } from './jobs.js';

/** The recurring jobs the worker keeps queued. Cleanup does not depend on Mux. */
export function recurringRules({ videoAvailable }) {
  return [
    ...(videoAvailable ? [{ type: 'reconcile_videos', everySeconds: 600 }] : []),
    { type: 'cleanup', everySeconds: 86400 },
  ];
}

/** Queues each recurring job unless one is queued, running, or was created within its interval. */
export async function ensureRecurring(db, rules) {
  for (const { type, everySeconds } of rules) {
    const recent = await db.query(
      `SELECT 1 FROM jobs WHERE type = ?
         AND (status IN ('queued', 'running') OR created_at > UTC_TIMESTAMP(3) - INTERVAL ? SECOND) LIMIT 1`,
      [type, everySeconds]);
    if (!recent.length) await enqueue(db, type, {});
  }
}
