import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { enqueue } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { runWorker } from '../server/worker.js';
import { createScratchDb } from './helpers/db.js';

let scratch, db;
beforeAll(async () => { scratch = await createScratchDb(); db = scratch.db; await migrate(db); });
beforeEach(async () => {
  await db.query('DELETE FROM jobs');
  await db.query('DELETE FROM worker_runs');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(async () => { await scratch?.drop(); });

const statuses = async () => (await db.query('SELECT status FROM jobs ORDER BY id')).map((r) => r.status);

describe('worker (spec section 11)', () => {
  test('runs waiting jobs, records the run and exits', async () => {
    await enqueue(db, 'hello', { n: 1 });
    await enqueue(db, 'hello', { n: 2 });
    const seen = [];
    expect(await runWorker({ db, handlers: { hello: async (p) => seen.push(p.n) } })).toEqual({ done: 2, failed: 0 });
    expect(seen).toEqual([1, 2]);
    const [run] = await db.query('SELECT * FROM worker_runs');
    expect(run).toMatchObject({ jobs_done: 2, jobs_failed: 0 });
    expect(run.finished_at).not.toBeNull();
  });

  test('records a run even with nothing to do', async () => {
    await runWorker({ db, handlers: {} });
    expect(await db.query('SELECT id FROM worker_runs')).toHaveLength(1);
  });

  test('keeps going after a failure, and refuses unknown job types', async () => {
    await enqueue(db, 'breaks');
    await enqueue(db, 'toString');
    await enqueue(db, 'works');
    const handlers = { breaks: async () => { throw new Error('no'); }, works: async () => {} };
    expect(await runWorker({ db, handlers })).toEqual({ done: 1, failed: 2 });
    expect(await statuses()).toEqual(['queued', 'queued', 'done']);
  });

  test('starts no new job after four minutes', async () => {
    await enqueue(db, 'slow');
    await enqueue(db, 'slow');
    let clock = 0;
    const handlers = { slow: async () => { clock += 5 * 60_000; } };
    expect(await runWorker({ db, handlers, now: () => clock })).toEqual({ done: 1, failed: 0 });
    expect(await statuses()).toEqual(['done', 'queued']);
  });

  test('passes the database and the attempt number to a handler', async () => {
    await enqueue(db, 'twice');
    const seen = [];
    let thrown = false;
    const handlers = { twice: async (_payload, context) => { seen.push(context); if (!thrown) { thrown = true; throw new Error('once'); } } };
    await runWorker({ db, handlers });
    await db.query('UPDATE jobs SET run_after = UTC_TIMESTAMP(3)');
    await runWorker({ db, handlers });
    expect(seen.map((c) => c.attempt)).toEqual([1, 2]);
    expect(seen[0].db).toBe(db);
  });

  test('forgets runs older than 30 days', async () => {
    await db.query('INSERT INTO worker_runs (started_at) VALUES (UTC_TIMESTAMP(3) - INTERVAL 31 DAY)');
    await runWorker({ db, handlers: {} });
    expect(await db.query('SELECT id FROM worker_runs')).toHaveLength(1);
  });
});
