export const MAX_RETRIES = 5;
const RETRY_DELAYS_SECONDS = [60, 300, 900, 3600, 14400];
// Longer than Hostinger's 30 minute cron limit, so a running job is never taken back.
export const STALE_AFTER_SECONDS = 31 * 60;
const DEADLOCK = 1213;

export async function enqueue(db, type, payload = {}, { delaySeconds = 0 } = {}) {
  const result = await db.query(
    'INSERT INTO jobs (type, payload, run_after) VALUES (?, ?, UTC_TIMESTAMP(3) + INTERVAL ? SECOND)',
    [type, JSON.stringify(payload), delaySeconds],
  );
  return result.insertId;
}

/** workerId must be unique to one worker, which holds one job at a time. */
export async function claim(db, workerId) {
  for (let tries = 1; ; tries += 1) {
    try {
      const result = await db.query(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = UTC_TIMESTAMP(3), locked_by = ?
         WHERE status = 'queued' AND run_after <= UTC_TIMESTAMP(3)
         ORDER BY run_after, id LIMIT 1`,
        [workerId],
      );
      if (!result.affectedRows) return null;
      break;
    } catch (err) {
      if (err.errno !== DEADLOCK || tries >= 5) throw err;
    }
  }
  const [job] = await db.query(
    "SELECT id, type, payload, attempts FROM jobs WHERE status = 'running' AND locked_by = ?",
    [workerId],
  );
  return { ...job, payload: JSON.parse(job.payload ?? '{}') };
}

export async function complete(db, jobId, workerId) {
  await db.query(
    `UPDATE jobs SET status = 'done', payload = NULL, last_error = NULL, locked_at = NULL, locked_by = NULL
     WHERE id = ? AND locked_by = ?`,
    [jobId, workerId],
  );
}

export async function fail(db, job, workerId, error) {
  const message = String(error?.message ?? error).slice(0, 1000);
  const retry = job.attempts <= MAX_RETRIES;
  const delay = retry ? RETRY_DELAYS_SECONDS[job.attempts - 1] : 0;
  const status = retry ? 'queued' : 'failed';
  // A job that will not run again no longer needs its payload, which may hold a link secret.
  await db.query(
    `UPDATE jobs SET status = ?, run_after = UTC_TIMESTAMP(3) + INTERVAL ? SECOND,
       last_error = ?, payload = IF(? = 'failed', NULL, payload), locked_at = NULL, locked_by = NULL
     WHERE id = ? AND locked_by = ?`,
    [status, delay, message, status, job.id, workerId],
  );
}

export async function recoverStale(db) {
  await db.query(
    `UPDATE jobs SET status = IF(attempts > ?, 'failed', 'queued'),
       payload = IF(attempts > ?, NULL, payload),
       last_error = 'The worker stopped before finishing this job.', locked_at = NULL, locked_by = NULL
     WHERE status = 'running' AND locked_at < UTC_TIMESTAMP(3) - INTERVAL ? SECOND`,
    [MAX_RETRIES, MAX_RETRIES, STALE_AFTER_SECONDS],
  );
}
