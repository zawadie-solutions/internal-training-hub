import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createTeam, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';

let t, admin, adminClient, leadClient, learnerClient, endpoints;
beforeAll(async () => {
  t = await createTestApp();
  admin = await createUser(t.db, { role: 'admin' });
  const lead = await createUser(t.db, { role: 'team_lead' });
  const learner = await createUser(t.db, { role: 'learner' });
  const target = await createUser(t.db, { role: 'learner' });
  const team = await createTeam(t.db);
  adminClient = await signedIn(t.app, admin.email);
  leadClient = await signedIn(t.app, lead.email);
  learnerClient = await signedIn(t.app, learner.email);
  endpoints = [
    ['get', '/api/users'],
    ['post', '/api/users', { email: 'new@example.com' }],
    ['patch', `/api/users/${target.id}`, { role: 'learner' }],
    ['post', `/api/users/${target.id}/resend`, {}],
    ['post', `/api/users/${target.id}/deactivate`, {}],
    ['post', `/api/users/${target.id}/reactivate`, {}],
    ['post', '/api/teams', { name: 'Nope' }],
    ['patch', `/api/teams/${team.id}`, { name: 'Nope' }],
    ['put', `/api/teams/${team.id}/members`, { members: [] }],
  ];
});
afterAll(async () => { await t?.drop(); });

describe('who may call each admin endpoint (spec section 4, FR-ADM-01)', () => {
  test('signed-out visitors get 401 on every one', async () => {
    for (const [method, url, body] of endpoints) {
      const res = await request(t.app)[method](url).send(body ?? {});
      expect(res.status, `${method} ${url}`).toBe(401);
    }
  });

  test('learners get 403 on every one', async () => {
    for (const [method, url, body] of endpoints) {
      const res = method === 'get' ? await learnerClient.get(url) : await learnerClient[method](url, body);
      expect(res.status, `${method} ${url}`).toBe(403);
    }
  });

  test('team leads get 403 on every one', async () => {
    for (const [method, url, body] of endpoints) {
      const res = method === 'get' ? await leadClient.get(url) : await leadClient[method](url, body);
      expect(res.status, `${method} ${url}`).toBe(403);
    }
  });

  test('an admin who sends a change without the CSRF token gets 403 on every one', async () => {
    for (const [method, url, body] of endpoints.filter(([m]) => m !== 'get')) {
      const res = await adminClient.agent[method](url).send(body ?? {});
      expect(res.status, `${method} ${url}`).toBe(403);
    }
  });

  test('a change sent from another website gets 403 even with the token', async () => {
    const res = await adminClient.agent.post('/api/teams').set('X-CSRF-Token', adminClient.csrf).set('Origin', 'https://evil.example').send({ name: 'Nope' });
    expect(res.status).toBe(403);
  });

  test('the admin can use the reading endpoints', async () => {
    expect((await adminClient.get('/api/users')).status).toBe(200);
    expect((await adminClient.get('/api/teams')).status).toBe(200);
  });

  test('a person deactivated by an admin is locked out of everything on the next request', async () => {
    const victim = await createUser(t.db, { role: 'admin' });
    const victimClient = await signedIn(t.app, victim.email);
    expect((await victimClient.get('/api/users')).status).toBe(200);
    await adminClient.post(`/api/users/${victim.id}/deactivate`, {});
    expect((await victimClient.get('/api/users')).status).toBe(401);
    expect((await victimClient.post('/api/teams', { name: 'Late' })).status).toBe(401);
  });
});
