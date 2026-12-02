import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { audit } from '../server/services/audit.js';
import { hit, purgeOldWindows, rateLimit } from '../server/services/rateLimit.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const rule = { limit: 3, windowSeconds: 60 };
const T0 = Date.UTC(2026, 11, 2, 10, 0, 5);

describe('rate limits kept in MySQL (spec section 12)', () => {
  test('allow the limit, refuse the next, and say when to retry', async () => {
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await hit(scratch.db, 'a', 'one', rule, T0));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[3].retryAfter).toBe(55);
  });

  test('start again in the next window', async () => {
    expect((await hit(scratch.db, 'a', 'one', rule, T0 + 60_000)).allowed).toBe(true);
  });

  test('count each name and each key on its own', async () => {
    for (let i = 0; i < 3; i += 1) await hit(scratch.db, 'b', 'one', rule, T0);
    expect((await hit(scratch.db, 'b', 'two', rule, T0)).allowed).toBe(true);
    expect((await hit(scratch.db, 'c', 'one', rule, T0)).allowed).toBe(true);
  });

  test('never store the raw key (it may be an email address)', async () => {
    await hit(scratch.db, 'd', 'person@example.com', rule, T0);
    const rows = await scratch.db.query("SELECT limit_key FROM rate_limits WHERE limit_key LIKE 'd:%'");
    expect(rows[0].limit_key).not.toContain('person');
  });

  test('the middleware answers 429 with Retry-After, and skips when there is no key', async () => {
    const app = express();
    app.get('/x', rateLimit(scratch.db, { name: 'mw', limit: 2, windowSeconds: 600, by: (req) => req.query.who }), (_req, res) => res.json({ ok: true }));
    expect((await request(app).get('/x?who=a')).status).toBe(200);
    expect((await request(app).get('/x?who=a')).status).toBe(200);
    const blocked = await request(app).get('/x?who=a');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'Too many attempts. Try again later.' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    for (let i = 0; i < 5; i += 1) expect((await request(app).get('/x')).status).toBe(200);
  });

  test('old windows are purged', async () => {
    await scratch.db.query("INSERT INTO rate_limits (limit_key, window_start, request_count) VALUES ('old', UTC_TIMESTAMP() - INTERVAL 3 DAY, 1)");
    await purgeOldWindows(scratch.db);
    expect(await scratch.db.query("SELECT 1 FROM rate_limits WHERE limit_key = 'old'")).toHaveLength(0);
  });
});

describe('audit log (spec section 12)', () => {
  test('records who did what to what', async () => {
    await audit(scratch.db, null, 'user.invite', 'user', 7, { role: 'learner' });
    const [row] = await scratch.db.query("SELECT actor_id, action, target_type, target_id, details FROM audit_log WHERE action = 'user.invite'");
    expect(row).toMatchObject({ actor_id: null, action: 'user.invite', target_type: 'user', target_id: 7 });
    expect(JSON.parse(row.details)).toEqual({ role: 'learner' });
  });
});
