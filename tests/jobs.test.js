import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { claim, complete, enqueue, fail, MAX_RETRIES, recoverStale } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch, db;
beforeAll(async () => { scratch = await createScratchDb(); db = scratch.db; await migrate(db); });
beforeEach(async () => { await db.query('DELETE FROM jobs'); });
afterAll(async () => { await scratch?.drop(); });

const row = async (id) => (await db.query('SELECT * FROM jobs WHERE id = ?', [id]))[0];
const makeDue = (id) => db.query('UPDATE jobs SET run_after = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [id]);

describe('job queue (spec section 11)', () => {
  test('hands out a queued job with its payload', async () => {
    const id = await enqueue(db, 'send_email', { to: 'a@example.com' });
    expect(await claim(db, 'w1')).toEqual({ id, type: 'send_email', payload: { to: 'a@example.com' }, attempts: 1 });
    expect(await claim(db, 'w2')).toBeNull();
  });

  test('never gives one job to two workers', async () => {
    for (let i = 0; i < 10; i += 1) await enqueue(db, 'cleanup');
    const claimed = await Promise.all(Array.from({ length: 10 }, (_, i) => claim(db, `w${i}`)));
    const ids = claimed.filter(Boolean).map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });

  test('leaves a delayed job alone', async () => {
    await enqueue(db, 'cleanup', {}, { delaySeconds: 60 });
    expect(await claim(db, 'w1')).toBeNull();
  });

  test('clears the payload when done, because links in it are secrets', async () => {
    const id = await enqueue(db, 'send_email', { link: 'secret' });
    await claim(db, 'w1');
    await complete(db, id, 'w1');
    expect(await row(id)).toMatchObject({ status: 'done', payload: null, locked_by: null });
  });

  test('retries five times, waiting longer each time, then fails', async () => {
    const id = await enqueue(db, 'cleanup');
    const waits = [];
    for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt += 1) {
      const job = await claim(db, 'w1');
      expect(job.attempts).toBe(attempt);
      await fail(db, job, 'w1', new Error(`boom ${attempt}`));
      const after = await row(id);
      if (after.status === 'queued') {
        waits.push(after.run_after - after.updated_at);
        await makeDue(id);
      }
    }
    expect(waits).toHaveLength(MAX_RETRIES);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(await row(id)).toMatchObject({ status: 'failed', last_error: 'boom 6' });
  });

  test('takes back a job whose worker died, but not a fresh one', async () => {
    const old = await enqueue(db, 'cleanup');
    await claim(db, 'dead');
    await db.query('UPDATE jobs SET locked_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ?', [old]);
    const fresh = await enqueue(db, 'cleanup');
    await claim(db, 'alive');
    await recoverStale(db);
    expect(await row(old)).toMatchObject({ status: 'queued', locked_by: null });
    expect(await row(fresh)).toMatchObject({ status: 'running', locked_by: 'alive' });
  });
});
