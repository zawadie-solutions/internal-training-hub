import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { claim, complete, enqueue, fail, MAX_RETRIES, recoverStale, STALE_AFTER_SECONDS } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const row = async (id) => (await scratch.db.query('SELECT status, payload FROM jobs WHERE id = ?', [id]))[0];

describe('job payloads hold secrets for as short a time as possible (spec section 11)', () => {
  test('are kept while a job will be retried', async () => {
    const id = await enqueue(scratch.db, 'send_email', { token: 'secret-1' });
    const job = await claim(scratch.db, 'w1');
    await fail(scratch.db, job, 'w1', new Error('smtp down'));
    expect(await row(id)).toMatchObject({ status: 'queued' });
    expect(JSON.parse((await row(id)).payload)).toEqual({ token: 'secret-1' });
  });

  test('are cleared when a job is done', async () => {
    const id = await enqueue(scratch.db, 'send_email', { token: 'secret-2' });
    const job = await claim(scratch.db, 'w2');
    await complete(scratch.db, job.id, 'w2');
    expect(await row(id)).toEqual({ status: 'done', payload: null });
  });

  test('are cleared when a job fails for the last time', async () => {
    const id = await enqueue(scratch.db, 'send_email', { token: 'secret-3' });
    await scratch.db.query('UPDATE jobs SET attempts = ? WHERE id = ?', [MAX_RETRIES, id]);
    const job = await claim(scratch.db, 'w3');
    await fail(scratch.db, job, 'w3', new Error('smtp down'));
    expect(await row(id)).toEqual({ status: 'failed', payload: null });
  });

  test('are cleared when a stuck job is given up on', async () => {
    const id = await enqueue(scratch.db, 'send_email', { token: 'secret-4' });
    await scratch.db.query(
      `UPDATE jobs SET status = 'running', attempts = ?, locked_by = 'dead', locked_at = UTC_TIMESTAMP(3) - INTERVAL ? SECOND WHERE id = ?`,
      [MAX_RETRIES + 1, STALE_AFTER_SECONDS + 60, id]);
    await recoverStale(scratch.db);
    expect(await row(id)).toEqual({ status: 'failed', payload: null });
  });
});
