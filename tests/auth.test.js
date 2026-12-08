import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { issueToken } from '../server/services/tokens.js';
import { addMember, createTeam, createUser, queuedEmails, signedIn, TEST_PASSWORD } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';

let t;
beforeAll(async () => { t = await createTestApp(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('DELETE FROM rate_limits'); });

const secret = () => t.config.sessionSecret;
const sid = (res) => (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('ith_sid='));
const INVALID_LINK = { error: 'This link is invalid or has expired.' };
const GENERIC = { error: 'Email or password is incorrect.' };
const NEW_PASSWORD = 'a brand new password';

async function invitedUser(email) {
  const user = await createUser(t.db, { email, status: 'invited' });
  const token = await issueToken(t.db, secret(), user.id, 'invite');
  return { user, token };
}

describe('FR-AUTH-01: invitation only', () => {
  test('there is no public registration route', async () => {
    for (const url of ['/api/auth/register', '/api/auth/signup', '/api/register', '/api/signup']) {
      expect((await request(t.app).post(url).send({ email: 'x@example.com', password: NEW_PASSWORD })).status).toBe(404);
    }
    expect((await request(t.app).post('/api/users').send({ email: 'x@example.com' })).status).toBe(401);
  });

  test('an invite link works once', async () => {
    const { token } = await invitedUser('once@example.com');
    const body = { token, name: 'Once', password: NEW_PASSWORD };
    expect((await request(t.app).post('/api/auth/accept-invite').send(body)).status).toBe(204);
    const again = await request(t.app).post('/api/auth/accept-invite').send(body);
    expect(again.status).toBe(400);
    expect(again.body).toEqual(INVALID_LINK);
  });

  test('an invite link expires after 72 hours', async () => {
    const { user, token } = await invitedUser('late@example.com');
    await t.db.query('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ?', [user.id]);
    const res = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Late', password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_LINK);
  });

  test('the page can check a link without using it', async () => {
    const { token } = await invitedUser('check@example.com');
    const good = await request(t.app).post('/api/auth/token-check').send({ type: 'invite', token });
    expect(good.body).toEqual({ valid: true, email: 'check@example.com' });
    expect((await request(t.app).post('/api/auth/token-check').send({ type: 'invite', token })).body.valid).toBe(true);
    expect((await request(t.app).post('/api/auth/token-check').send({ type: 'invite', token: 'nope' })).body).toEqual({ valid: false });
    expect((await request(t.app).post('/api/auth/token-check').send({ type: 'reset', token })).body).toEqual({ valid: false });
    expect((await request(t.app).post('/api/auth/token-check').send({ type: 'other', token })).status).toBe(400);
  });
});

describe('FR-AUTH-02: name and password', () => {
  test('accepting sets the name, stores a bcrypt hash and lets the person sign in', async () => {
    const { user, token } = await invitedUser('ada@example.com');
    const res = await request(t.app).post('/api/auth/accept-invite').send({ token, name: '  Ada   Lovelace ', password: NEW_PASSWORD });
    expect(res.status).toBe(204);
    const [row] = await t.db.query('SELECT name, status, password_hash FROM users WHERE id = ?', [user.id]);
    expect(row.name).toBe('Ada Lovelace');
    expect(row.status).toBe('active');
    expect(row.password_hash).toMatch(/^\$2[aby]\$12\$/);
    const login = await request(t.app).post('/api/auth/login').send({ email: 'ada@example.com', password: NEW_PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ email: 'ada@example.com', name: 'Ada Lovelace', role: 'learner' });
  }, 20_000);

  test('a short password is refused and the link stays usable', async () => {
    const { token } = await invitedUser('short@example.com');
    const short = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Short', password: 'only11chars' });
    expect(short.status).toBe(400);
    expect(short.body.error).toMatch(/12 characters/);
    const ok = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Short', password: NEW_PASSWORD });
    expect(ok.status).toBe(204);
  }, 20_000);

  test('a password over 72 bytes and a missing name are refused', async () => {
    const { token } = await invitedUser('long@example.com');
    const long = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Long', password: 'a'.repeat(73) });
    expect(long.status).toBe(400);
    expect(long.body.error).toMatch(/72/);
    const noName = await request(t.app).post('/api/auth/accept-invite').send({ token, name: '  ', password: NEW_PASSWORD });
    expect(noName.status).toBe(400);
  });

  test('wrong password and unknown email get the same answer', async () => {
    const user = await createUser(t.db, { email: 'known@example.com' });
    const wrong = await request(t.app).post('/api/auth/login').send({ email: user.email, password: 'not the password' });
    const unknown = await request(t.app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'not the password' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(GENERIC);
    expect(unknown.body).toEqual(GENERIC);
    expect(sid(wrong)).toBeUndefined();
  });

  test('someone who has not accepted, or has been deactivated, cannot sign in', async () => {
    const invited = await createUser(t.db, { email: 'pending@example.com', status: 'invited' });
    const gone = await createUser(t.db, { email: 'gone@example.com', status: 'deactivated' });
    for (const email of [invited.email, gone.email]) {
      const res = await request(t.app).post('/api/auth/login').send({ email, password: TEST_PASSWORD });
      expect(res.status).toBe(401);
      expect(res.body).toEqual(GENERIC);
    }
  });

  test('bad input to login is a 401 with the same answer, not a crash', async () => {
    for (const body of [{}, { email: 5, password: 5 }, { email: 'x@example.com' }, { password: 'x' }]) {
      const res = await request(t.app).post('/api/auth/login').send(body);
      expect(res.status).toBe(401);
      expect(res.body).toEqual(GENERIC);
    }
  });
});

describe('sessions and cookies (spec section 12)', () => {
  test('the cookie is HttpOnly and SameSite=Lax, and Secure in production only', async () => {
    const user = await createUser(t.db);
    const dev = await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(sid(dev)).toMatch(/HttpOnly/i);
    expect(sid(dev)).toMatch(/SameSite=Lax/i);
    expect(sid(dev)).not.toMatch(/Secure/i);
    const production = t.appWith({ production: true, appUrl: 'https://training.example.com', allowedOrigins: ['https://training.example.com'] });
    const prod = await request(production).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(sid(prod)).toMatch(/Secure/i);
  });

  test('a new session ID is issued at login and the old one stops working', async () => {
    const user = await createUser(t.db);
    const first = await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    const firstCookie = sid(first).split(';')[0];
    const second = await request(t.app).post('/api/auth/login').set('Cookie', firstCookie).send({ email: user.email, password: TEST_PASSWORD });
    expect(sid(second).split(';')[0]).not.toBe(firstCookie);
    expect((await request(t.app).get('/api/auth/me').set('Cookie', firstCookie)).status).toBe(401);
  });

  test('me needs a session and reports the user, teams and CSRF token', async () => {
    expect((await request(t.app).get('/api/auth/me')).status).toBe(401);
    const lead = await createUser(t.db, { role: 'team_lead', name: 'Lena' });
    const team = await createTeam(t.db, 'Onboarding');
    await addMember(t.db, team.id, lead.id, true);
    const me = await signedIn(t.app, lead.email);
    const res = await me.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: lead.id, email: lead.email, name: 'Lena', role: 'team_lead' });
    expect(res.body.teams).toEqual([{ id: team.id, name: 'Onboarding', isLead: true }]);
    expect(res.body.csrfToken).toBe(me.csrf);
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  test('logout ends the session and clears the cookie, even without a current CSRF token', async () => {
    const user = await createUser(t.db);
    const me = await signedIn(t.app, user.email);
    const out = await me.agent.post('/api/auth/logout');
    expect(out.status).toBe(204);
    expect(sid(out)).toMatch(/ith_sid=;/);
    expect((await me.get('/api/auth/me')).status).toBe(401);
  });

  test('logout with a stale CSRF token still ends the server session', async () => {
    const user = await createUser(t.db);
    const me = await signedIn(t.app, user.email);
    const out = await me.agent.post('/api/auth/logout').set('X-CSRF-Token', 'a stale token');
    expect(out.status).toBe(204);
    expect((await me.get('/api/auth/me')).status).toBe(401);
  });

  test('logout from another website is still refused and the session stays', async () => {
    const user = await createUser(t.db);
    const me = await signedIn(t.app, user.email);
    const out = await me.agent.post('/api/auth/logout').set('Origin', 'https://evil.example');
    expect(out.status).toBe(403);
    expect((await me.get('/api/auth/me')).status).toBe(200);
  });

  test('the cookie is Secure on any https deployment, even if NODE_ENV is not production', async () => {
    const user = await createUser(t.db);
    const https = t.appWith({ appUrl: 'https://training.example.com', allowedOrigins: ['https://training.example.com'], production: false });
    const res = await request(https).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(sid(res)).toMatch(/Secure/i);
    const local = await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(sid(local)).not.toMatch(/Secure/i);
  });

  test('a sign-in from another website is refused', async () => {
    const user = await createUser(t.db);
    const res = await request(t.app).post('/api/auth/login').set('Origin', 'https://evil.example').send({ email: user.email, password: TEST_PASSWORD });
    expect(res.status).toBe(403);
  });
});

describe('FR-AUTH-03: password reset', () => {
  test('the answer is the same for a known and an unknown email, but only a known one is mailed', async () => {
    const user = await createUser(t.db, { email: 'reset.me@example.com' });
    await t.db.query('DELETE FROM jobs');
    const known = await request(t.app).post('/api/auth/reset-request').send({ email: user.email });
    const unknown = await request(t.app).post('/api/auth/reset-request').send({ email: 'no.one@example.com' });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    const emails = await queuedEmails(t.db);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ kind: 'reset', userId: user.id });
  });

  test('is not offered to people who have not accepted or were deactivated', async () => {
    await createUser(t.db, { email: 'p@example.com', status: 'invited' });
    await createUser(t.db, { email: 'd@example.com', status: 'deactivated' });
    await t.db.query('DELETE FROM jobs');
    for (const email of ['p@example.com', 'd@example.com']) {
      expect((await request(t.app).post('/api/auth/reset-request').send({ email })).status).toBe(202);
    }
    expect(await queuedEmails(t.db)).toHaveLength(0);
  });

  test('the link works once, sets the password, and ends every session', async () => {
    const user = await createUser(t.db, { email: 'forgot@example.com' });
    const old = await signedIn(t.app, user.email);
    const token = await issueToken(t.db, secret(), user.id, 'reset');
    const res = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect((await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD })).body).toEqual(INVALID_LINK);
    expect((await old.get('/api/auth/me')).status).toBe(401);
    expect((await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD })).status).toBe(401);
    expect((await request(t.app).post('/api/auth/login').send({ email: user.email, password: NEW_PASSWORD })).status).toBe(200);
  }, 20_000);

  test('the link expires after 1 hour', async () => {
    const user = await createUser(t.db);
    const token = await issueToken(t.db, secret(), user.id, 'reset');
    await t.db.query('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ?', [user.id]);
    const res = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_LINK);
  });

  test('a weak new password is refused and the link stays usable', async () => {
    const user = await createUser(t.db);
    const token = await issueToken(t.db, secret(), user.id, 'reset');
    expect((await request(t.app).post('/api/auth/reset').send({ token, password: 'short' })).status).toBe(400);
    expect((await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD })).status).toBe(204);
  }, 20_000);

  test('an invite link cannot reset a password', async () => {
    const { token } = await invitedUser('mix@example.com');
    const res = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    expect(res.status).toBe(400);
  });

  test('asking for a reset is limited per email', async () => {
    for (let i = 0; i < 3; i += 1) {
      expect((await request(t.app).post('/api/auth/reset-request').send({ email: 'spam@example.com' })).status).toBe(202);
    }
    expect((await request(t.app).post('/api/auth/reset-request').send({ email: 'spam@example.com' })).status).toBe(429);
  });
});

describe('rate limits (spec section 12)', () => {
  test('sign-in is limited per email, even for the right password', async () => {
    const user = await createUser(t.db, { email: 'target@example.com' });
    // The limit counts in fixed 15 minute windows, so attempts that straddle two are counted apart. The clock the app
    // reads is held one minute into the current window.
    const windowMs = 15 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / windowMs) * windowMs + 60_000 });
    try {
      for (let i = 0; i < 10; i += 1) {
        expect((await request(t.app).post('/api/auth/login').send({ email: user.email, password: `wrong password ${i}` })).status).toBe(401);
      }
      const blocked = await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBe(String(14 * 60));
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);
});

describe('accepting and resetting are all or nothing', () => {
  const failOnce = (match) => {
    const real = t.db.transaction.bind(t.db);
    return vi.spyOn(t.db, 'transaction').mockImplementationOnce((work) =>
      real(async (tx) => {
        const wrapped = {
          query: async (sql, params) => {
            if (match.test(sql)) throw new Error('simulated database failure');
            return tx.query(sql, params);
          },
        };
        return work(wrapped);
      }),
    );
  };

  test('a failure while saving an invite does not use the link up', async () => {
    const { user, token } = await invitedUser('atomic-invite@example.com');
    const spy = failOnce(/^UPDATE users/);
    const failed = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Atomic', password: NEW_PASSWORD });
    spy.mockRestore();
    expect(failed.status).toBe(500);
    const [row] = await t.db.query('SELECT status FROM users WHERE id = ?', [user.id]);
    expect(row.status).toBe('invited');
    const again = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Atomic', password: NEW_PASSWORD });
    expect(again.status).toBe(204);
  }, 20_000);

  test('accepting for someone who is no longer invited is a 400 and leaves the token unspent', async () => {
    const { user, token } = await invitedUser('already@example.com');
    await t.db.query("UPDATE users SET status = 'deactivated' WHERE id = ?", [user.id]);
    const res = await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'Already', password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_LINK);
    const [row] = await t.db.query('SELECT used_at FROM auth_tokens WHERE user_id = ?', [user.id]);
    expect(row.used_at).toBeNull();
  }, 20_000);

  test('a failure while saving a reset keeps the old password and the link', async () => {
    const user = await createUser(t.db, { email: 'atomic-reset@example.com' });
    const token = await issueToken(t.db, secret(), user.id, 'reset');
    const spy = failOnce(/^DELETE FROM sessions/);
    const failed = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    spy.mockRestore();
    expect(failed.status).toBe(500);
    expect((await request(t.app).post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD })).status).toBe(200);
    const again = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    expect(again.status).toBe(204);
    expect((await request(t.app).post('/api/auth/login').send({ email: user.email, password: NEW_PASSWORD })).status).toBe(200);
  }, 30_000);

  test('a reset for someone no longer active is a 400 and leaves the token unspent', async () => {
    const user = await createUser(t.db, { email: 'gone-reset@example.com' });
    const token = await issueToken(t.db, secret(), user.id, 'reset');
    await t.db.query("UPDATE users SET status = 'deactivated' WHERE id = ?", [user.id]);
    const res = await request(t.app).post('/api/auth/reset').send({ token, password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_LINK);
    const [row] = await t.db.query("SELECT used_at FROM auth_tokens WHERE user_id = ? AND type = 'reset'", [user.id]);
    expect(row.used_at).toBeNull();
  }, 20_000);
});
