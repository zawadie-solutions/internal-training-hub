import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { enqueue } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { ensureRecurring, recurringRules } from '../server/recurring.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => { scratch = await createScratchDb(); await migrate(scratch.db); });
afterAll(async () => { await scratch?.drop(); });
beforeEach(async () => { await scratch.db.query('DELETE FROM jobs'); });
const count = async (type) => (await scratch.db.query('SELECT 1 FROM jobs WHERE type = ?', [type])).length;
const rules = [{ type: 'reconcile_videos', everySeconds: 600 }, { type: 'cleanup', everySeconds: 86400 }];

describe('recurring jobs (plan decision Q10)', () => {
  test('queues each job once when none exists', async () => {
    await ensureRecurring(scratch.db, rules);
    await ensureRecurring(scratch.db, rules);
    expect(await count('reconcile_videos')).toBe(1);
    expect(await count('cleanup')).toBe(1);
  });

  test('queues again once the interval has passed, but not while one is queued or running', async () => {
    await ensureRecurring(scratch.db, rules);
    await scratch.db.query("UPDATE jobs SET status = 'done', created_at = UTC_TIMESTAMP(3) - INTERVAL 11 MINUTE WHERE type = 'reconcile_videos'");
    await ensureRecurring(scratch.db, rules);
    expect(await count('reconcile_videos')).toBe(2);
    await scratch.db.query("UPDATE jobs SET status = 'running', created_at = UTC_TIMESTAMP(3) - INTERVAL 2 DAY WHERE type = 'cleanup'");
    await ensureRecurring(scratch.db, rules);
    expect(await count('cleanup')).toBe(1);
  });

  test('does not start a second copy of a job another worker already queued', async () => {
    await enqueue(scratch.db, 'reconcile_videos', {});
    await ensureRecurring(scratch.db, rules);
    expect(await count('reconcile_videos')).toBe(1);
  });
});

describe('recurringRules', () => {
  test('cleanup is always scheduled daily; reconcile only when video is available', () => {
    expect(recurringRules({ videoAvailable: false })).toEqual([{ type: 'cleanup', everySeconds: 86400 }]);
    expect(recurringRules({ videoAvailable: true }).map((r) => r.type)).toEqual(['reconcile_videos', 'cleanup']);
  });
});
