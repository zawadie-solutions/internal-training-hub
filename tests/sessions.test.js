import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { COOKIE_NAME, loadSession, requireAuth, requireRole, verifyCsrf, verifyOrigin } from '../server/middleware/auth.js';
import { migrate } from '../server/migrate.js';
import { createSessions, IDLE_SECONDS } from '../server/services/sessions.js';
import { createUser } from './helpers/accounts.js';
import { testConfig } from './helpers/config.js';
import { createScratchDb } from './helpers/db.js';

let scratch, sessions, app;
const config = testConfig();

beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
  sessions = createSessions({ db: scratch.db, secret: config.sessionSecret });
  app = express();
  app.use('/api', express.json(), loadSession({ sessions }), verifyOrigin(config), verifyCsrf);
  app.get('/api/me', requireAuth, (req, res) => res.json(req.auth.user));
  app.post('/api/change', requireAuth, (_req, res) => res.json({ ok: true }));
  app.get('/api/admin', requireAuth, requireRole('admin'), (_req, res) => res.json({ ok: true }));
});
afterAll(async () => { await scratch?.drop(); });

const cookie = (id) => `${COOKIE_NAME}=${id}`;

describe('sessions (spec section 12)', () => {
  test('store only a hash of the cookie value', async () => {
    const user = await createUser(scratch.db);
    const { id } = await sessions.create(user.id);
    const rows = await scratch.db.query('SELECT session_id FROM sessions WHERE user_id = ?', [user.id]);
    expect(rows[0].session_id).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].session_id).not.toBe(id);
  });

  test('expire after 8 hours idle', async () => {
    const user = await createUser(scratch.db);
    const { id } = await sessions.create(user.id);
    expect(IDLE_SECONDS).toBe(8 * 3600);
    expect(await sessions.load(id)).not.toBeNull();
    await scratch.db.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ?', [user.id]);
    expect(await sessions.load(id)).toBeNull();
    const res = await request(app).get('/api/me').set('Cookie', cookie(id));
    expect(res.status).toBe(401);
  });

  test('stay open while in use: each use pushes the expiry back to 8 hours', async () => {
    const user = await createUser(scratch.db);
    const { id } = await sessions.create(user.id);
    await scratch.db.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) + INTERVAL 1 HOUR WHERE user_id = ?', [user.id]);
    await sessions.load(id);
    const [row] = await scratch.db.query(
      'SELECT expires_at > UTC_TIMESTAMP(3) + INTERVAL 7 HOUR AS extended FROM sessions WHERE user_id = ?', [user.id]);
    expect(Number(row.extended)).toBe(1);
  });

  test('refuse an unknown or malformed cookie', async () => {
    expect(await sessions.load('not-a-session')).toBeNull();
    expect(await sessions.load(undefined)).toBeNull();
    expect(await sessions.load('x'.repeat(500))).toBeNull();
  });

  test('stop working at once when the user is deactivated (FR-ADM-01)', async () => {
    const user = await createUser(scratch.db);
    const { id } = await sessions.create(user.id);
    expect((await request(app).get('/api/me').set('Cookie', cookie(id))).status).toBe(200);
    await scratch.db.query("UPDATE users SET status = 'deactivated' WHERE id = ?", [user.id]);
    expect((await request(app).get('/api/me').set('Cookie', cookie(id))).status).toBe(401);
  });

  test('destroy and destroyAllForUser end them', async () => {
    const user = await createUser(scratch.db);
    const one = await sessions.create(user.id);
    const two = await sessions.create(user.id);
    await sessions.destroy(one.id);
    expect(await sessions.load(one.id)).toBeNull();
    expect(await sessions.load(two.id)).not.toBeNull();
    await sessions.destroyAllForUser(user.id);
    expect(await sessions.load(two.id)).toBeNull();
  });
});

describe('request checks (spec section 12)', () => {
  test('signed-out requests get 401', async () => {
    expect((await request(app).get('/api/me')).status).toBe(401);
  });

  test('a signed-in user of the wrong role gets 403', async () => {
    const user = await createUser(scratch.db, { role: 'learner' });
    const { id } = await sessions.create(user.id);
    expect((await request(app).get('/api/admin').set('Cookie', cookie(id))).status).toBe(403);
    const admin = await createUser(scratch.db, { role: 'admin' });
    const adminSession = await sessions.create(admin.id);
    expect((await request(app).get('/api/admin').set('Cookie', cookie(adminSession.id))).status).toBe(200);
  });

  test('a forged change without the CSRF token is refused', async () => {
    const user = await createUser(scratch.db);
    const { id, csrfToken } = await sessions.create(user.id);
    const forged = await request(app).post('/api/change').set('Cookie', cookie(id)).send({});
    expect(forged.status).toBe(403);
    const wrong = await request(app).post('/api/change').set('Cookie', cookie(id)).set('X-CSRF-Token', 'nope').send({});
    expect(wrong.status).toBe(403);
    const real = await request(app).post('/api/change').set('Cookie', cookie(id)).set('X-CSRF-Token', csrfToken).send({});
    expect(real.status).toBe(200);
  });

  test('a change from another website is refused even with the token', async () => {
    const user = await createUser(scratch.db);
    const { id, csrfToken } = await sessions.create(user.id);
    const foreign = await request(app).post('/api/change')
      .set('Cookie', cookie(id)).set('X-CSRF-Token', csrfToken).set('Origin', 'https://evil.example').send({});
    expect(foreign.status).toBe(403);
    const own = await request(app).post('/api/change')
      .set('Cookie', cookie(id)).set('X-CSRF-Token', csrfToken).set('Origin', 'http://localhost:3000').send({});
    expect(own.status).toBe(200);
  });

  test('reading needs no token', async () => {
    const user = await createUser(scratch.db);
    const { id } = await sessions.create(user.id);
    expect((await request(app).get('/api/me').set('Cookie', cookie(id))).status).toBe(200);
  });
});
