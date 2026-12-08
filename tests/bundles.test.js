import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { setHolding } from '../server/services/assignments.js';
import { addMember, createTeam, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { race } from './helpers/race.js';

let t, w, admin, admin2, leadA, leadB, learner, memberB, courseA, courseB, unpublishedB;
const q = (sql, params) => t.db.query(sql, params);
async function published(teamId, title) {
  const courseId = await createCourse(t.db, teamId, title);
  const { lessonId, versionId } = await createLesson(t.db, courseId);
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
  return courseId;
}
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  memberB = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, memberB.id);
  const secondAdmin = await createUser(t.db, { role: 'admin' });
  [admin, admin2, leadA, leadB, learner] = await Promise.all(
    [w.admin, secondAdmin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['assignments', 'user_bundles', 'bundles', 'courses']) await q(`DELETE FROM ${table}`);
  courseA = await published(w.teamA.id, 'Course A');
  courseB = await published(w.teamB.id, 'Course B');
  unpublishedB = await createCourse(t.db, w.teamB.id, 'Secret plan B');
});

const url = (id) => `/api/bundles/${id}`;
const applyUrl = (id) => `/api/bundles/${id}/apply`;
const holdingUrl = (userId, bundleId) => `/api/assignments/users/${userId}/bundles/${bundleId}`;
const holdings = () => q("SELECT user_id, bundle_id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, by_admin, revoked_at FROM user_bundles ORDER BY user_id, bundle_id");
const bundles = () => q('SELECT id, name, team_id FROM bundles ORDER BY id');
const courseIdsOf = async (id) => (await q('SELECT course_id FROM bundle_courses WHERE bundle_id = ? ORDER BY position', [id])).map((r) => r.course_id);
const audits = async (action, targetId) => (await q('SELECT id, actor_id, details FROM audit_log WHERE action = ? AND target_id = ? ORDER BY id', [action, targetId]))
  .map((r) => ({ id: r.id, actor: r.actor_id, details: JSON.parse(String(r.details)) }));
async function make(agent, { name = 'Starters', courseIds = [courseA], teamId = null } = {}) {
  const res = await agent.post('/api/bundles', { name, courseIds, teamId });
  if (res.status !== 201) throw new Error(`bundle not made: ${res.status} ${res.text}`);
  return res.body.bundle.id;
}
const teamBundle = (courseIds = [courseA]) => make(leadA, { courseIds, teamId: w.teamA.id });
const listed = async (agent, id) => (await agent.get('/api/assignments/options')).body.bundles.find((b) => b.id === id);
/** Team A's current members who are not deactivated. */
const membersA = () => [w.leadA.id, w.learner.id].sort((a, b) => a - b);

describe('creating a bundle (FR-ASN-02, L2)', () => {
  test('a lead creates a team bundle with a published course of another team, and it is audited', async () => {
    const res = await leadA.post('/api/bundles', { name: '  Team   starters ', courseIds: [courseB, courseA], teamId: w.teamA.id });
    expect(res.status).toBe(201);
    const { id } = res.body.bundle;
    expect(res.body.bundle).toEqual({ id, name: 'Team starters', teamId: w.teamA.id, teamName: w.teamA.name, courseIds: [courseB, courseA], hiddenCourses: 0, editable: true });
    expect(await courseIdsOf(id)).toEqual([courseB, courseA]);
    expect(await audits('bundle.create', id)).toMatchObject([{ actor: w.leadA.id, details: { name: 'Team starters', teamId: w.teamA.id, courseIds: [courseB, courseA] } }]);
  });

  test('refused: another team, no team, an unpublished course of another team, an unknown course, learners and signed out', async () => {
    const body = { name: 'Starters', courseIds: [courseA], teamId: w.teamA.id };
    expect((await leadA.post('/api/bundles', { ...body, teamId: w.teamB.id })).status).toBe(404);
    expect((await leadA.post('/api/bundles', { ...body, teamId: 999999 })).status).toBe(404);
    expect((await leadA.post('/api/bundles', { ...body, teamId: null })).status).toBe(400);
    expect((await leadA.post('/api/bundles', { name: 'Starters', courseIds: [] })).status).toBe(400);
    expect((await leadA.post('/api/bundles', { ...body, courseIds: [courseA, unpublishedB] })).status).toBe(404);
    expect((await leadA.post('/api/bundles', { ...body, courseIds: [999999] })).status).toBe(404);
    expect((await admin.post('/api/bundles', { ...body, teamId: 999999 })).status).toBe(404);
    expect((await learner.post('/api/bundles', body)).status).toBe(403);
    expect((await request(t.app).post('/api/bundles').send(body)).status).toBe(401);
    expect(await bundles()).toEqual([]);
  });

  test('a bad name or course list is 400', async () => {
    const many = Array.from({ length: 101 }, (_, i) => i + 1);
    for (const body of [
      { name: '   ', courseIds: [] }, { name: 'x'.repeat(121), courseIds: [] }, { name: 5, courseIds: [] },
      { name: 'A' }, { name: 'A', courseIds: courseA }, { name: 'A', courseIds: ['abc'] },
      { name: 'A', courseIds: [courseA, courseA] }, { name: 'A', courseIds: many },
    ]) expect((await admin.post('/api/bundles', body)).status).toBe(400);
    expect(await bundles()).toEqual([]);
    expect((await admin.post('/api/bundles', { name: 'Empty', courseIds: [] })).status).toBe(201);
  });

  test('an admin creates a company-wide bundle that a lead can assign but not change', async () => {
    const res = await admin.post('/api/bundles', { name: 'Onboarding', courseIds: [courseA], teamId: null });
    expect(res.status).toBe(201);
    expect(res.body.bundle).toMatchObject({ teamId: null, teamName: null, editable: true });
    const { id } = res.body.bundle;
    expect(await listed(leadA, id)).toMatchObject({ editable: false });
    expect((await leadA.patch(url(id), { name: 'Mine now' })).status).toBe(403);
    expect((await leadA.delete(url(id), { confirm: true })).status).toBe(403);
    expect((await leadA.put(holdingUrl(w.learner.id, id), {})).status).toBe(200);
    expect(await bundles()).toEqual([{ id, name: 'Onboarding', team_id: null }]);
  });

  test('another team\'s lead does not see a team bundle', async () => {
    const id = await teamBundle();
    expect(await listed(leadB, id)).toBeUndefined();
    expect((await leadB.patch(url(id), { name: 'Taken' })).status).toBe(404);
    expect((await leadB.delete(url(id), { confirm: true })).status).toBe(404);
    expect((await leadB.post(applyUrl(id), { teamId: w.teamB.id })).status).toBe(404);
    expect((await leadB.put(holdingUrl(memberB.id, id), {})).status).toBe(404);
    expect((await bundles())[0].name).toBe('Starters');
    expect(await holdings()).toEqual([]);
  });

  test('changing, deleting and applying are refused to learners and signed out, and unknown ids are not found', async () => {
    const id = await teamBundle();
    for (const [method, path, body] of [['patch', url(id), { name: 'x' }], ['delete', url(id), { confirm: true }], ['post', applyUrl(id), { teamId: w.teamA.id }]]) {
      expect((await learner[method](path, body)).status).toBe(403);
      expect((await request(t.app)[method](path).send(body)).status).toBe(401);
    }
    for (const bad of [999999, 'abc', '1e0']) {
      expect((await admin.patch(url(bad), { name: 'x' })).status).toBe(404);
      expect((await admin.delete(url(bad), { confirm: true })).status).toBe(404);
      expect((await admin.post(applyUrl(bad), { teamId: w.teamA.id })).status).toBe(404);
    }
    expect(await bundles()).toHaveLength(1);
    expect(await holdings()).toEqual([]);
  });
});

describe('applying a bundle to a team (FR-ASN-02, L5, L7)', () => {
  test('every member gets it once, and applying again changes no date', async () => {
    const gone = await createUser(t.db, { status: 'deactivated' });
    await addMember(t.db, w.teamA.id, gone.id);
    const id = await teamBundle();
    const first = await leadA.post(applyUrl(id), { teamId: w.teamA.id, dueDate: '2027-01-15' });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ assigned: 2, alreadyHad: 0, skipped: 0 });
    const again = await leadA.post(applyUrl(id), { teamId: w.teamA.id, dueDate: '2028-06-01' });
    expect(again.body).toEqual({ assigned: 0, alreadyHad: 2, skipped: 0 });
    const expected = membersA().map((userId) => ({ user_id: userId, bundle_id: id, due: '2027-01-15', by_admin: 0, revoked_at: null }));
    expect(await holdings()).toEqual(expected);

    const joiner = await createUser(t.db);
    await addMember(t.db, w.teamA.id, joiner.id);
    expect(await holdings()).toEqual(expected);   // L7
    expect((await audits('bundle.apply', id)).map((a) => a.details)).toEqual([
      { teamId: w.teamA.id, dueDate: '2027-01-15', assigned: 2, alreadyHad: 0, skipped: 0 },
      { teamId: w.teamA.id, dueDate: '2028-06-01', assigned: 0, alreadyHad: 2, skipped: 0 },
    ]);
    await q('DELETE FROM users WHERE id IN (?, ?)', [joiner.id, gone.id]);
  });

  test('what an admin gave is skipped for a lead, and a removed holding is given again', async () => {
    const id = await make(admin, { name: 'Onboarding' });
    await admin.put(holdingUrl(w.learner.id, id), { dueDate: '2027-01-15' });
    await leadA.put(holdingUrl(w.leadA.id, id), {});
    await leadA.delete(holdingUrl(w.leadA.id, id));
    const res = await leadA.post(applyUrl(id), { teamId: w.teamA.id, dueDate: '2027-05-01' });
    expect(res.body).toEqual({ assigned: 1, alreadyHad: 0, skipped: 1 });
    expect((await holdings()).find((h) => h.user_id === w.learner.id)).toMatchObject({ due: '2027-01-15', by_admin: 1 });
    expect((await holdings()).find((h) => h.user_id === w.leadA.id)).toMatchObject({ due: '2027-05-01', by_admin: 0, revoked_at: null });
  });

  test('a lead applies to their own teams only, an admin to any, and a bad date is 400', async () => {
    const company = await make(admin, { name: 'Onboarding' });
    expect((await leadA.post(applyUrl(company), { teamId: w.teamB.id })).status).toBe(404);
    expect((await leadA.post(applyUrl(company), {})).status).toBe(404);
    expect((await admin.post(applyUrl(company), { teamId: 999999 })).status).toBe(404);
    expect((await leadA.post(applyUrl(company), { teamId: w.teamA.id, dueDate: '2027-02-30' })).status).toBe(400);
    expect(await holdings()).toEqual([]);
    expect((await admin.post(applyUrl(company), { teamId: w.teamB.id })).body).toEqual({ assigned: 2, alreadyHad: 0, skipped: 0 });
    expect((await holdings()).every((h) => h.by_admin === 1 && h.due === null)).toBe(true);
  });

  test('a team with no members gets nothing', async () => {
    const empty = await createTeam(t.db);
    const company = await make(admin, { name: 'Onboarding' });
    expect((await admin.post(applyUrl(company), { teamId: empty.id })).body).toEqual({ assigned: 0, alreadyHad: 0, skipped: 0 });
    await q('DELETE FROM teams WHERE id = ?', [empty.id]);
  });
});

describe('when a lead may change their team\'s bundle (L4)', () => {
  const REFUSAL = 'Someone was given this bundle by an administrator, or is no longer on your team. Ask an administrator to change it.';
  async function refused(id) {
    const patch = await leadA.patch(url(id), { name: 'Changed', courseIds: [courseB] });
    const del = await leadA.delete(url(id), { confirm: true });
    expect([patch.status, del.status]).toEqual([409, 409]);
    expect([patch.body.error, del.body.error]).toEqual([REFUSAL, REFUSAL]);
    expect((await bundles())[0].name).toBe('Starters');
    expect(await courseIdsOf(id)).toEqual([courseA]);
  }

  test('not once an admin has given it to someone, until that holding is removed', async () => {
    const id = await teamBundle();
    await admin.put(holdingUrl(w.learner.id, id), {});
    await refused(id);
    expect((await admin.patch(url(id), { name: 'By admin' })).status).toBe(200);
    expect((await admin.delete(holdingUrl(w.learner.id, id))).status).toBe(204);
    expect((await leadA.patch(url(id), { name: 'Mine again' })).status).toBe(200);
  });

  test('not once a holder has left the team', async () => {
    const mover = await createUser(t.db);
    await addMember(t.db, w.teamA.id, mover.id);
    const id = await teamBundle();
    await leadA.put(holdingUrl(mover.id, id), {});
    expect((await leadA.patch(url(id), { name: 'Starters' })).status).toBe(200);
    await q('DELETE FROM team_members WHERE user_id = ?', [mover.id]);
    await refused(id);
    expect((await admin.patch(url(id), { courseIds: [courseB] })).status).toBe(200);
    expect(await courseIdsOf(id)).toEqual([courseB]);
    await q('DELETE FROM users WHERE id = ?', [mover.id]);
  });
});

describe('editing and deleting (FR-ASN-02)', () => {
  test('a change is saved and audited, and a body with nothing in it is 400', async () => {
    const id = await teamBundle([courseA]);
    const res = await leadA.patch(url(id), { name: 'Week one', courseIds: [courseB, courseA] });
    expect(res.status).toBe(200);
    expect(res.body.bundle).toMatchObject({ id, name: 'Week one', courseIds: [courseB, courseA] });
    expect(await courseIdsOf(id)).toEqual([courseB, courseA]);
    expect((await audits('bundle.update', id)).map((a) => a.details)).toEqual([{ fields: ['name', 'courseIds'], name: 'Week one', courseIds: [courseB, courseA] }]);
    expect((await leadA.patch(url(id), {})).status).toBe(400);
    expect((await leadA.patch(url(id), { name: '' })).status).toBe(400);
    expect((await leadA.patch(url(id), { courseIds: [courseA, courseA] })).status).toBe(400);
    expect((await leadA.patch(url(id), { courseIds: [courseA, unpublishedB] })).status).toBe(404);
    expect(await courseIdsOf(id)).toEqual([courseB, courseA]);
  });

  test('a course already in the bundle may stay though it could not be added now', async () => {
    const id = await teamBundle([courseA, courseB]);
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseB]);
    expect((await leadA.patch(url(id), { courseIds: [courseB, courseA] })).status).toBe(200);
    expect(await courseIdsOf(id)).toEqual([courseB, courseA]);
    expect((await leadA.patch(url(id), { courseIds: [courseA] })).status).toBe(200);
    expect((await leadA.patch(url(id), { courseIds: [courseA, courseB] })).status).toBe(404);
  });

  test('deleting needs confirm, removes the bundle and its holdings, is audited and leaves progress alone', async () => {
    const id = await teamBundle();
    await leadA.post(applyUrl(id), { teamId: w.teamA.id });
    await leadA.delete(holdingUrl(w.leadA.id, id));
    const [{ id: lessonId, versionId }] = await q('SELECT l.id, l.published_version_id AS versionId FROM lessons l WHERE l.course_id = ?', [courseA]);
    await q("INSERT INTO video_progress (user_id, mux_asset_id, watched_ranges) VALUES (?, ?, '[]')", [w.learner.id, `asset-${id}`]);
    await q('INSERT INTO material_reads (user_id, stored_name) VALUES (?, ?)', [w.learner.id, `file-${id}`]);
    await q('INSERT INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [w.learner.id, lessonId, versionId]);
    const count = async () => Promise.all(['video_progress', 'material_reads', 'lesson_progress'].map(async (table) => Number((await q(`SELECT COUNT(*) AS n FROM ${table}`))[0].n)));
    const before = await count();

    expect((await leadA.delete(url(id))).status).toBe(400);
    expect((await leadA.delete(url(id), { confirm: 'yes' })).status).toBe(400);
    expect(await bundles()).toHaveLength(1);
    expect((await leadA.delete(url(id), { confirm: true })).status).toBe(204);
    expect(await bundles()).toEqual([]);
    expect(await holdings()).toEqual([]);
    expect(await courseIdsOf(id)).toEqual([]);
    expect(await count()).toEqual(before);
    expect(await audits('bundle.delete', id)).toMatchObject([{ actor: w.leadA.id, details: { name: 'Starters', holders: 1 } }]);
    expect((await leadA.delete(url(id), { confirm: true })).status).toBe(404);
  });
});

describe('courses a lead cannot see inside a bundle (FR-ASN-02, L1, L2)', () => {
  test('are counted, not named, in a company-wide bundle', async () => {
    const id = await make(admin, { name: 'Onboarding', courseIds: [courseA, unpublishedB] });
    expect(await listed(leadA, id)).toMatchObject({ courseIds: [courseA], hiddenCourses: 1 });
    expect(await listed(admin, id)).toMatchObject({ courseIds: [courseA, unpublishedB], hiddenCourses: 0 });
    expect(await listed(leadB, id)).toMatchObject({ courseIds: [courseA, unpublishedB], hiddenCourses: 0 });   // their own course
  });

  test('stay where they are when a lead edits their bundle, and the replies do not name them', async () => {
    const id = await teamBundle([courseA]);
    await admin.patch(url(id), { courseIds: [courseA, unpublishedB, courseB] });
    expect(await listed(leadA, id)).toMatchObject({ courseIds: [courseA, courseB], hiddenCourses: 1 });
    const res = await leadA.patch(url(id), { courseIds: [courseB, courseA] });
    expect(res.body.bundle).toMatchObject({ courseIds: [courseB, courseA], hiddenCourses: 1 });
    expect(await courseIdsOf(id)).toEqual([courseB, unpublishedB, courseA]);
    expect((await leadA.patch(url(id), { courseIds: [] })).body.bundle).toMatchObject({ courseIds: [], hiddenCourses: 1 });
    expect(await courseIdsOf(id)).toEqual([unpublishedB]);
  });

  test('sending a hidden id answers the same whether the bundle holds it or not', async () => {
    const other = await createCourse(t.db, w.teamB.id, 'Another secret B');
    const id = await teamBundle([courseA]);
    await admin.patch(url(id), { courseIds: [courseA, unpublishedB] });
    const inside = await leadA.patch(url(id), { courseIds: [courseA, unpublishedB] });
    const outside = await leadA.patch(url(id), { courseIds: [courseA, other] });
    expect([inside.status, outside.status]).toEqual([404, 404]);
    expect(inside.body).toEqual(outside.body);
    expect(await courseIdsOf(id)).toEqual([courseA, unpublishedB]);
  });
});

describe('requests at the same moment (FR-ASN-02, L4, L5)', () => {
  const pause = () => new Promise((resolve) => { setTimeout(resolve, 500); });
  const statuses = (answers) => answers.map((a) => a.status);
  const lockBundles = (...ids) => [`SELECT id FROM bundles WHERE id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids];

  // Both lock the bundle first, so they run one after the other: each order is tried once. A new bundle each time,
  // because deleted holdings that InnoDB has not purged yet lock gaps that the app's own rows never do (it keeps rows).
  test('applying while someone else gives the same bundle to a member', async () => {
    for (const applyFirst of [true, false]) {
      const id = await make(admin, { name: 'Onboarding' });
      const apply = () => leadA.post(applyUrl(id), { teamId: w.teamA.id });
      const give = () => admin2.put(holdingUrl(w.learner.id, id), { dueDate: '2027-01-15' });
      const answers = await race(t.dbConfig, [lockBundles(id)], applyFirst ? [apply, give] : [give, apply], { inOrder: true });
      expect(statuses(answers)).toEqual([200, 200]);
      // Applying first reaches both members. Giving first leaves an administrator's holding, which a lead skips (L3).
      expect(answers[applyFirst ? 0 : 1].body).toEqual(applyFirst
        ? { assigned: 2, alreadyHad: 0, skipped: 0 }
        : { assigned: 1, alreadyHad: 0, skipped: 1 });
      const given = (await holdings()).filter((h) => h.bundle_id === id);
      expect(given).toHaveLength(2);
      expect(given.find((h) => h.user_id === w.learner.id)).toMatchObject({ due: '2027-01-15', by_admin: 1 });
    }
  });

  test('two applies at once, of one bundle and of two bundles, give each person each bundle once', async () => {
    for (let round = 0; round < 3; round += 1) {
      const first = await make(admin, { name: 'One' });
      const second = await make(admin, { name: 'Two' });
      const answers = await race(t.dbConfig, [lockBundles(first, second)], [
        () => admin.post(applyUrl(first), { teamId: w.teamA.id }), () => admin2.post(applyUrl(first), { teamId: w.teamA.id }),
        () => leadA.post(applyUrl(second), { teamId: w.teamA.id }), () => admin.post(applyUrl(second), { teamId: w.teamB.id }),
      ]);
      expect(statuses(answers)).toEqual([200, 200, 200, 200]);
      expect(answers[0].body.assigned + answers[1].body.assigned).toBe(2);
      expect((await holdings()).filter((h) => [first, second].includes(h.bundle_id))).toHaveLength(6);
    }
  });

  test('a lead\'s edit or delete waits for an admin who is giving the bundle, then is refused', async () => {
    const id = await teamBundle();
    const scope = { userId: w.admin.id, isAdmin: true, teamIds: [] };
    for (const send of [() => leadA.patch(url(id), { courseIds: [courseB] }), () => leadA.delete(url(id), { confirm: true })]) {
      await q('DELETE FROM user_bundles');
      let pending;
      await t.db.transaction(async (tx) => {
        await tx.query('SELECT id FROM bundles WHERE id = ? FOR UPDATE', [id]);
        pending = send().then((res) => res);
        await pause();
        await setHolding(tx, 'bundle', { scope, userId: w.learner.id, targetId: id, dueDate: null });
      });
      expect((await pending).status).toBe(409);
      expect(await courseIdsOf(id)).toEqual([courseA]);
    }
  });

  test('giving and applying wait for an edit that is under way, and find a deleted bundle gone', async () => {
    for (const send of [(id) => admin.put(holdingUrl(w.learner.id, id), {}), (id) => admin.post(applyUrl(id), { teamId: w.teamA.id })]) {
      const id = await teamBundle();
      let pending;
      let answered = false;
      await t.db.transaction(async (tx) => {
        await tx.query('SELECT id FROM bundles WHERE id = ? FOR UPDATE', [id]);
        pending = send(id).then((res) => { answered = true; return res; });
        await pause();
        expect(answered).toBe(false);
        await tx.query('DELETE FROM bundles WHERE id = ?', [id]);
      });
      expect((await pending).status).toBe(404);
    }
    expect(await holdings()).toEqual([]);
  });

  // Both lock the bundle first, so each order is tried once: an edit that came first is saved before the bundle is
  // given; one that came second is refused, because the admin's holder would be changed.
  test('a lead editing while an admin gives the bundle never changes what the admin\'s holder was given', async () => {
    for (const editFirst of [true, false]) {
      const id = await teamBundle();
      const edit = () => leadA.patch(url(id), { courseIds: [courseB] });
      const give = () => admin.put(holdingUrl(w.learner.id, id), {});
      const answers = await race(t.dbConfig, [lockBundles(id)], editFirst ? [edit, give] : [give, edit], { inOrder: true });
      const [edited, gave] = editFirst ? answers : [answers[1], answers[0]];
      expect(gave.status).toBe(200);
      const [given] = await q("SELECT id FROM audit_log WHERE action = 'assignment.set' AND details = ?", [JSON.stringify({ bundleId: id, dueDate: null })]);
      if (editFirst) {
        expect(edited.status).toBe(200);
        expect((await audits('bundle.update', id))[0].id).toBeLessThan(given.id);
      } else {
        expect(edited.status).toBe(409);
        expect(await courseIdsOf(id)).toEqual([courseA]);
      }
    }
  });

  test('deleting, removing, giving and applying at once never fail', async () => {
    for (let round = 0; round < 3; round += 1) {
      const id = await teamBundle();
      const other = await teamBundle();
      await leadA.post(applyUrl(id), { teamId: w.teamA.id });
      // The removal locks people, not the bundle, so its first lock is held as well.
      const answers = await race(t.dbConfig, [lockBundles(id, other), ['SELECT id FROM users WHERE id IN (?, ?) FOR UPDATE', [w.admin.id, w.leadA.id]]], [
        () => leadA.delete(url(id), { confirm: true }), () => admin.delete(holdingUrl(w.leadA.id, id)),
        () => admin2.put(holdingUrl(w.learner.id, id), {}), () => admin.post(applyUrl(other), { teamId: w.teamA.id }),
        () => admin2.post(applyUrl(id), { teamId: w.teamA.id }),
      ]);
      for (const answer of answers) expect([200, 204, 404, 409]).toContain(answer.status);
    }
  });

  // A delete locks its holders' rows, then removes rows next to the following bundle's. A change of that bundle by one of
  // those holders must therefore lock their own row before it touches any course row, not at the audit entry.
  test('a change waits for its author\'s row before it touches the courses of the bundle', async () => {
    const id = await teamBundle([courseA]);
    let pending;
    await t.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [w.leadA.id]);
      pending = leadA.patch(url(id), { courseIds: [courseB, courseA] }).then((res) => res);
      await pause();
      expect(await tx.query('SELECT course_id FROM bundle_courses WHERE bundle_id = ? FOR UPDATE', [id])).toHaveLength(1);
    });
    expect((await pending).status).toBe(200);
    expect(await courseIdsOf(id)).toEqual([courseB, courseA]);
  });

  test('adding a course that its author is saving into does not deadlock', async () => {
    // Adding a lesson or a course SOP locks the course row, then share-locks the author through a foreign key.
    const id = await teamBundle([]);
    let pending;
    await t.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM courses WHERE id = ? FOR UPDATE', [courseA]);
      pending = leadA.patch(url(id), { courseIds: [courseA] }).then((res) => res);
      await pause();
      await tx.query('SELECT id FROM users WHERE id = ? LOCK IN SHARE MODE', [w.leadA.id]);
    });
    expect((await pending).status).toBe(200);
  });

  test('deleting one bundle while a holder of it changes the next one never fails', async () => {
    // Each held bundle (empty or not) with each change (adding before or after the next bundle's course).
    for (const [heldCourses, nextCourses] of [[[], [courseA]], [[courseA, courseB], [courseA]], [[], [courseA, courseB]], [[courseA, courseB], [courseA, courseB]]]) {
      await q('DELETE FROM bundles');
      const held = await teamBundle(heldCourses);
      const next = await teamBundle([courseB]);
      expect((await leadA.put(holdingUrl(w.leadA.id, held), {})).status).toBe(200);
      const answers = await race(t.dbConfig, [lockBundles(held, next)], [
        () => admin.delete(url(held), { confirm: true }), () => leadA.patch(url(next), { courseIds: nextCourses }),
      ]);
      expect(statuses(answers)).toEqual([204, 200]);
    }
  });

  test('changing the courses of different bundles at once does not deadlock', async () => {
    for (let round = 0; round < 3; round += 1) {
      await q('DELETE FROM bundles');
      const ids = [];
      for (let i = 0; i < 4; i += 1) ids.push(await make(admin, { courseIds: [] }));
      const together = (send) => race(t.dbConfig, [lockBundles(...ids)], ids.map((id, i) => () => send(id, i)));
      const change = (courseIds) => together((id, i) => (i % 2 ? admin : admin2).patch(url(id), { courseIds }));
      expect(statuses(await change([courseA, courseB]))).toEqual([200, 200, 200, 200]);
      expect(statuses(await change([unpublishedB, courseA]))).toEqual([200, 200, 200, 200]);
      expect(statuses(await together((id) => admin.delete(url(id), { confirm: true })))).toEqual([204, 204, 204, 204]);
    }
  });
});
