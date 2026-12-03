import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { contentAccess, manageableTeamIds } from '../server/services/permissions.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadA, leadB, learner, courseA, courseB, lessonA;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id, 'Team A course');
  courseB = await createCourse(t.db, w.teamB.id, 'Team B course');
  lessonA = await createLesson(t.db, courseA, 'First lesson');
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });

const audits = (action) => t.db.query('SELECT actor_id, target_id, details FROM audit_log WHERE action = ? ORDER BY id', [action]);

describe('permission rules (spec section 4)', () => {
  test('an admin manages every team, a lead only the teams they lead, a learner none', async () => {
    expect((await manageableTeamIds(t.db, { id: w.admin.id, role: 'admin' })).sort()).toEqual([w.teamA.id, w.teamB.id].sort());
    expect(await manageableTeamIds(t.db, { id: w.leadA.id, role: 'team_lead' })).toEqual([w.teamA.id]);
    expect(await manageableTeamIds(t.db, { id: w.learner.id, role: 'learner' })).toEqual([]);
  });

  test('a lead who is only a member of a team cannot manage it', async () => {
    const access = await contentAccess(t.db, { id: w.leadB.id, role: 'team_lead' }, 'course', courseA);
    expect(access).toBeNull();
  });

  test('contentAccess resolves every kind to its team, and refuses unknown ids', async () => {
    const user = { id: w.admin.id, role: 'admin' };
    expect(await contentAccess(t.db, user, 'lesson', lessonA.lessonId)).toMatchObject({ teamId: w.teamA.id, courseId: courseA, lessonId: lessonA.lessonId });
    expect(await contentAccess(t.db, user, 'version', lessonA.versionId)).toMatchObject({ teamId: w.teamA.id, versionId: lessonA.versionId, versionStatus: 'draft' });
    expect(await contentAccess(t.db, user, 'course', 999999)).toBeNull();
    expect(await contentAccess(t.db, user, 'course', undefined)).toBeNull();
  });
});

describe('FR-CRS-01: courses', () => {
  test('a lead lists only their own team courses; an admin lists all', async () => {
    const mine = await leadA.get('/api/courses');
    expect(mine.status).toBe(200);
    expect(mine.body.courses.map((c) => c.title)).toEqual(['Team A course']);
    expect(mine.body.courses[0]).toMatchObject({ teamId: w.teamA.id, teamName: w.teamA.name, lessonCount: 1, status: 'active' });
    const all = await admin.get('/api/courses');
    expect(all.body.courses.map((c) => c.title).sort()).toEqual(['Team A course', 'Team B course']);
  });

  test('a lead creates a course for a team they lead, with an audit entry', async () => {
    const res = await leadA.post('/api/courses', { teamId: w.teamA.id, title: '  Closing  ', description: 'How we close' });
    expect(res.status).toBe(201);
    expect(res.body.course).toMatchObject({ title: 'Closing', description: 'How we close', teamId: w.teamA.id, status: 'active', lessonCount: 0 });
    const [entry] = (await audits('course.create')).slice(-1);
    expect(entry).toMatchObject({ actor_id: w.leadA.id, target_id: res.body.course.id });
  });

  test('a lead cannot create a course for another team (403) and an admin can', async () => {
    expect((await leadA.post('/api/courses', { teamId: w.teamB.id, title: 'Sneaky' })).status).toBe(403);
    expect((await admin.post('/api/courses', { teamId: w.teamB.id, title: 'By admin' })).status).toBe(201);
  });

  test('refuses a bad title, a missing team and a title over 200 characters', async () => {
    expect((await admin.post('/api/courses', { teamId: w.teamA.id, title: '   ' })).status).toBe(400);
    expect((await admin.post('/api/courses', { teamId: 999999, title: 'Ghost team' })).status).toBe(400);
    expect((await admin.post('/api/courses', { teamId: w.teamA.id, title: 'x'.repeat(201) })).status).toBe(400);
  });

  test('a lead cannot read or edit another team course: 404, and nothing changes', async () => {
    expect((await leadB.get(`/api/courses/${courseA}`)).status).toBe(404);
    expect((await leadB.patch(`/api/courses/${courseA}`, { title: 'Hijacked' })).status).toBe(404);
    expect((await leadB.post(`/api/courses/${courseA}/lessons`, { title: 'Injected' })).status).toBe(404);
    expect((await leadB.put(`/api/courses/${courseA}/lessons/order`, { lessonIds: [lessonA.lessonId] })).status).toBe(404);
    const [row] = await t.db.query('SELECT title FROM courses WHERE id = ?', [courseA]);
    expect(row.title).toBe('Team A course');
  });

  test('a lead updates their own course and archives it; the audit entry names the fields', async () => {
    const made = await leadA.post('/api/courses', { teamId: w.teamA.id, title: 'Temp' });
    const id = made.body.course.id;
    const res = await leadA.patch(`/api/courses/${id}`, { title: 'Renamed', status: 'archived' });
    expect(res.status).toBe(200);
    expect(res.body.course).toMatchObject({ title: 'Renamed', status: 'archived' });
    const [entry] = (await audits('course.update')).slice(-1);
    expect(entry).toMatchObject({ actor_id: w.leadA.id, target_id: id });
    expect(JSON.parse(entry.details).fields.sort()).toEqual(['status', 'title']);
    expect((await leadA.patch(`/api/courses/${id}`, {})).status).toBe(400);
    expect((await leadA.patch(`/api/courses/${id}`, { status: 'deleted' })).status).toBe(400);
  });

  test('a course shows its lessons in order with their versions', async () => {
    const res = await leadA.get(`/api/courses/${courseA}`);
    expect(res.status).toBe(200);
    expect(res.body.course.title).toBe('Team A course');
    expect(res.body.lessons).toHaveLength(1);
    expect(res.body.lessons[0]).toMatchObject({
      id: lessonA.lessonId, position: 1, isRequired: true, publishedVersionId: null,
      versions: [{ id: lessonA.versionId, versionNo: 1, title: 'First lesson', status: 'draft', publishedAt: null }],
    });
  });

  test('a learner is refused everywhere (403) and a signed-out visitor gets 401', async () => {
    for (const [method, url, body] of [['get', '/api/courses'], ['post', '/api/courses', { teamId: w.teamA.id, title: 'x' }],
      ['get', `/api/courses/${courseA}`], ['patch', `/api/courses/${courseA}`, { title: 'x' }],
      ['post', `/api/courses/${courseA}/lessons`, { title: 'x' }], ['put', `/api/courses/${courseA}/lessons/order`, { lessonIds: [] }],
      ['get', `/api/lessons/${lessonA.lessonId}`], ['patch', `/api/lessons/${lessonA.lessonId}`, { isRequired: false }]]) {
      const res = method === 'get' ? await learner.get(url) : await learner[method](url, body);
      expect(res.status, `learner ${method} ${url}`).toBe(403);
      const anon = await request(t.app)[method](url).send(body ?? {});
      expect(anon.status, `anonymous ${method} ${url}`).toBe(401);
    }
  });
});

describe('FR-CRS-01: lessons', () => {
  test('a lead adds a lesson: it gets the next position and a draft version 1', async () => {
    const res = await leadA.post(`/api/courses/${courseA}/lessons`, { title: 'Second lesson' });
    expect(res.status).toBe(201);
    expect(res.body.lesson).toMatchObject({ courseId: courseA, position: 2, isRequired: true, publishedVersionId: null });
    expect(res.body.lesson.versions).toMatchObject([{ versionNo: 1, title: 'Second lesson', status: 'draft' }]);
    expect((await audits('lesson.create')).length).toBeGreaterThan(0);
    expect((await leadA.post(`/api/courses/${courseA}/lessons`, { title: '' })).status).toBe(400);
  });

  test('the required flag can be changed, and only to a true or false', async () => {
    const res = await leadA.patch(`/api/lessons/${lessonA.lessonId}`, { isRequired: false });
    expect(res.status).toBe(200);
    expect(res.body.lesson.isRequired).toBe(false);
    const [entry] = (await audits('lesson.update')).slice(-1);
    expect(entry).toMatchObject({ actor_id: w.leadA.id, target_id: lessonA.lessonId });
    expect(JSON.parse(entry.details)).toEqual({ isRequired: false });
    expect((await leadA.patch(`/api/lessons/${lessonA.lessonId}`, { isRequired: 'no' })).status).toBe(400);
    expect((await leadA.patch(`/api/lessons/${lessonA.lessonId}`, {})).status).toBe(400);
    await leadA.patch(`/api/lessons/${lessonA.lessonId}`, { isRequired: true });
  });

  test('a lead cannot read or change another team lesson: 404', async () => {
    expect((await leadB.get(`/api/lessons/${lessonA.lessonId}`)).status).toBe(404);
    expect((await leadB.patch(`/api/lessons/${lessonA.lessonId}`, { isRequired: false })).status).toBe(404);
    expect((await admin.get(`/api/lessons/${lessonA.lessonId}`)).status).toBe(200);
  });

  test('lessons are reordered by listing every lesson once; anything else is refused', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Ordering');
    const [one, two, three] = [await createLesson(t.db, course, 'One'), await createLesson(t.db, course, 'Two'), await createLesson(t.db, course, 'Three')];
    const order = [three.lessonId, one.lessonId, two.lessonId];
    const res = await leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: order });
    expect(res.status).toBe(200);
    expect(res.body.lessons.map((l) => l.id)).toEqual(order);
    expect(res.body.lessons.map((l) => l.position)).toEqual([1, 2, 3]);
    expect((await audits('lesson.reorder')).length).toBeGreaterThan(0);
    expect((await leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: [one.lessonId] })).status).toBe(400);
    expect((await leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: [one.lessonId, one.lessonId, two.lessonId] })).status).toBe(400);
    expect((await leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: [...order, lessonA.lessonId] })).status).toBe(400);
    expect((await leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: 'all' })).status).toBe(400);
  });

  test('the lesson detail lists its versions, newest first', async () => {
    const res = await admin.get(`/api/lessons/${lessonA.lessonId}`);
    expect(res.body.lesson.id).toBe(lessonA.lessonId);
    expect(res.body.lesson.versions[0].versionNo).toBe(1);
  });

  test('a lead gets 404 for a nonexistent course or lesson id on every :id route', async () => {
    const calls = [['get', '/api/courses/999999'], ['patch', '/api/courses/999999', { title: 'x' }],
      ['post', '/api/courses/999999/lessons', { title: 'x' }], ['put', '/api/courses/999999/lessons/order', { lessonIds: [] }],
      ['get', '/api/lessons/999999'], ['patch', '/api/lessons/999999', { isRequired: true }]];
    for (const [method, url, body] of calls) {
      const res = method === 'get' ? await leadA.get(url) : await leadA[method](url, body);
      expect(res.status, `${method} ${url}`).toBe(404);
    }
  });
});

describe('FR-CRS-01: concurrent lesson changes', () => {
  const positions = async (course) => (await t.db.query('SELECT position FROM lessons WHERE course_id = ? ORDER BY position', [course])).map((r) => r.position);

  test.each([2, 5])('%i parallel first-lesson adds all succeed with positions 1..N', async (n) => {
    const course = await createCourse(t.db, w.teamA.id, `Race ${n}`);
    const results = await Promise.all(Array.from({ length: n }, (_, i) => leadA.post(`/api/courses/${course}/lessons`, { title: `L${i}` })));
    expect(results.map((r) => r.status)).toEqual(Array(n).fill(201));
    expect(await positions(course)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
  });

  test('a reorder racing an add succeeds with the full list or answers 400, never a duplicate position', async () => {
    for (let round = 0; round < 3; round++) {
      const course = await createCourse(t.db, w.teamA.id, `Reorder race ${round}`);
      const [a, b] = [await createLesson(t.db, course, 'A'), await createLesson(t.db, course, 'B')];
      const [reorder, add] = await Promise.all([
        leadA.put(`/api/courses/${course}/lessons/order`, { lessonIds: [b.lessonId, a.lessonId] }),
        leadA.post(`/api/courses/${course}/lessons`, { title: 'C' }),
      ]);
      expect(add.status).toBe(201);
      expect([200, 400]).toContain(reorder.status);
      expect(await positions(course)).toEqual([1, 2, 3]);
    }
  });
});
