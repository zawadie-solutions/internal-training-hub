import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { publish } from './helpers/training.js';

// The sidebar's open count (C4; FR-AI-05): GET /api/escalations?count=1 answers { openCount } only, in the same scope
// as the list.
let t, w;
const q = (sql, params) => t.db.query(sql, params);
const escalation = (userId, lessonId, status = 'open') => q(
  "INSERT INTO escalations (user_id, lesson_id, type, question, answer, status) VALUES (?, ?, 'uncovered', 'Q?', 'A.', ?)", [userId, lessonId, status]);

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const inB = await createUser(t.db, { role: 'learner' });
  const lessonA = await createLesson(t.db, await createCourse(t.db, w.teamA.id, 'A course'), 'A lesson');
  const lessonB = await createLesson(t.db, await createCourse(t.db, w.teamB.id, 'B course'), 'B lesson');
  await publish(t.db, lessonA);
  await publish(t.db, lessonB);
  await escalation(w.learner.id, lessonA.lessonId);
  await escalation(w.learner.id, lessonA.lessonId);
  await escalation(w.learner.id, lessonA.lessonId, 'answered');
  await escalation(inB.id, lessonB.lessonId);
});
afterAll(async () => { await t?.drop(); });

describe('GET /api/escalations?count=1', () => {
  test('signed out 401, learner 403', async () => {
    expect((await request(t.app).get('/api/escalations?count=1')).status).toBe(401);
    const res = await (await signedIn(t.app, w.learner.email)).get('/api/escalations?count=1');
    expect(res.status).toBe(403);
    expect(res.body.openCount).toBeUndefined();
  });

  test('each lead counts open questions on their own teams only; admins count all; no list is sent', async () => {
    const counts = {};
    for (const [name, user] of [['leadA', w.leadA], ['leadB', w.leadB], ['admin', w.admin]]) {
      const res = await (await signedIn(t.app, user.email)).get('/api/escalations?count=1');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body)).toEqual(['openCount']);
      counts[name] = res.body.openCount;
      const list = await (await signedIn(t.app, user.email)).get('/api/escalations?status=open');
      expect(list.body.openCount).toBe(res.body.openCount);
    }
    expect(counts).toEqual({ leadA: 2, leadB: 1, admin: 3 });
  });

  test('a lead with no team counts nothing', async () => {
    const lone = await createUser(t.db, { role: 'team_lead' });
    const res = await (await signedIn(t.app, lone.email)).get('/api/escalations?count=1');
    expect(res.body).toEqual({ openCount: 0 });
  });
});
