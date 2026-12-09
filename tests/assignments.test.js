import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { removeHolding, setHolding } from '../server/services/assignments.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { race } from './helpers/race.js';

let t, w, admin, admin2, secondAdmin, leadA, leadB, learner, memberB, courseA, courseB, unpublishedB;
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
  secondAdmin = await createUser(t.db, { role: 'admin' });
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

const url = (userId, courseId) => `/api/assignments/users/${userId}/courses/${courseId}`;
const bundleUrl = (userId, bundleId) => `/api/assignments/users/${userId}/bundles/${bundleId}`;
const rows = () => q("SELECT user_id, course_id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, by_admin, revoked_at FROM assignments ORDER BY id");
const bundleRows = () => q("SELECT user_id, bundle_id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, by_admin, revoked_at FROM user_bundles ORDER BY id");
const createBundle = async (name, teamId = null) => (await q('INSERT INTO bundles (name, team_id) VALUES (?, ?)', [name, teamId])).insertId;

describe('who may assign what to whom (FR-ASN-01, L1)', () => {
  test('a lead assigns any published course to their member, with a due date, and it is audited', async () => {
    const res = await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    expect(res.status).toBe(200);
    expect(await rows()).toEqual([{ user_id: w.learner.id, course_id: courseB, due: '2027-01-15', by_admin: 0, revoked_at: null }]);
    const [entry] = await q("SELECT details FROM audit_log WHERE action = 'assignment.set' ORDER BY id DESC LIMIT 1");
    expect(String(entry.details)).toContain(String(courseB));
  });

  test('refused: another team\'s member, an unpublished course of another team, learners and signed out', async () => {
    expect((await leadA.put(url(memberB.id, courseA), {})).status).toBe(404);
    expect((await leadA.put(url(w.learner.id, unpublishedB), {})).status).toBe(404);
    expect((await leadB.put(url(w.learner.id, courseB), {})).status).toBe(404);
    expect((await learner.put(url(w.learner.id, courseB), {})).status).toBe(403);
    expect((await request(t.app).put(url(w.learner.id, courseB)).send({})).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  test('an admin may assign anything to anyone, and a lead their own unpublished course', async () => {
    expect((await admin.put(url(memberB.id, unpublishedB), {})).status).toBe(200);
    expect((await leadB.put(url(memberB.id, unpublishedB), {})).status).toBe(409);   // the admin's assignment (L3)
    expect((await leadB.put(url(memberB.id, courseB), {})).status).toBe(200);
    expect((await leadB.put(url(w.leadB.id, unpublishedB), {})).status).toBe(200);   // their own course, to themselves (L1)
  });

  test('an archived course cannot be assigned, and a deactivated person or a bad id is not found', async () => {
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseA]);
    expect((await admin.put(url(w.learner.id, courseA), {})).status).toBe(404);
    expect((await leadA.put(url(w.learner.id, courseA), {})).status).toBe(404);
    const gone = await createUser(t.db, { status: 'deactivated' });
    await addMember(t.db, w.teamA.id, gone.id);
    expect((await admin.put(url(gone.id, courseB), {})).status).toBe(404);
    expect((await leadA.put(url(gone.id, courseB), {})).status).toBe(404);
    expect((await admin.put(url(999999, courseB), {})).status).toBe(404);
    expect((await admin.put(url(w.learner.id, 999999), {})).status).toBe(404);
    expect((await admin.put(url('1e0', courseB), {})).status).toBe(404);
    expect((await admin.delete(url(w.learner.id, 'abc'))).status).toBe(404);
    expect(await rows()).toEqual([]);
  });

  test('a team lead role that leads no team can assign nothing', async () => {
    const idle = await createUser(t.db, { role: 'team_lead' });
    await addMember(t.db, w.teamA.id, idle.id, false);
    const agent = await signedIn(t.app, idle.email);
    expect((await agent.put(url(w.learner.id, courseA), {})).status).toBe(404);
    expect((await agent.put(url(idle.id, courseA), {})).status).toBe(404);
    expect((await agent.get('/api/assignments/people')).body).toEqual({ people: [] });
    const options = await agent.get('/api/assignments/options');
    expect(options.body.courses.map((c) => c.title).sort()).toEqual(['Course A', 'Course B']);
    expect(options.body.teams).toEqual([]);
    await q('DELETE FROM users WHERE id = ?', [idle.id]);
  });

  test('a bad date is 400', async () => {
    for (const dueDate of ['soon', '2027-02-30', '01/02/2027', 5]) expect((await admin.put(url(w.learner.id, courseA), { dueDate })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});

describe('changing and removing (FR-ASN-01, L3, L5)', () => {
  test('assigning again changes the date and creates no second row; removal keeps the row', async () => {
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    await leadA.put(url(w.learner.id, courseB), { dueDate: null });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0].due).toBeNull();
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(204);
    expect((await rows())[0].revoked_at).not.toBeNull();
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(404);
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-03-01' });
    expect((await rows())[0]).toMatchObject({ due: '2027-03-01', revoked_at: null });
    const [{ n }] = await q("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'assignment.revoke' AND target_id = ? AND details LIKE ?", [w.learner.id, `%"courseId":${courseB}}%`]);
    expect(Number(n)).toBe(1);
  });

  test('a lead cannot change or remove what an admin assigned', async () => {
    await admin.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    expect((await leadA.put(url(w.learner.id, courseB), { dueDate: '2028-01-01' })).status).toBe(409);
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(409);
    expect((await rows())[0]).toMatchObject({ due: '2027-01-15', by_admin: 1, revoked_at: null });
  });

  test('an admin takes over a lead\'s assignment, and once removed a lead may give it again', async () => {
    await leadA.put(url(w.learner.id, courseB), {});
    await admin.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(409);
    expect((await admin.delete(url(w.learner.id, courseB))).status).toBe(204);
    expect((await leadA.put(url(w.learner.id, courseB), {})).status).toBe(200);
    expect((await rows())[0]).toMatchObject({ by_admin: 0, revoked_at: null });
  });

  test('removal is refused outside the scope, and works for a course archived since (L8)', async () => {
    await leadA.put(url(w.learner.id, courseA), {});
    expect((await leadB.delete(url(w.learner.id, courseA))).status).toBe(404);
    expect((await learner.delete(url(w.learner.id, courseA))).status).toBe(403);
    expect((await request(t.app).delete(url(w.learner.id, courseA))).status).toBe(401);
    expect((await rows())[0].revoked_at).toBeNull();
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseA]);
    expect((await leadA.delete(url(w.learner.id, courseA))).status).toBe(204);
  });

  test('a person who leaves the team keeps the training, and the old lead can no longer change it (L8)', async () => {
    const mover = await createUser(t.db);
    await addMember(t.db, w.teamA.id, mover.id);
    await leadA.put(url(mover.id, courseA), {});
    await q('DELETE FROM team_members WHERE user_id = ?', [mover.id]);
    expect((await leadA.put(url(mover.id, courseA), { dueDate: '2027-01-15' })).status).toBe(404);
    expect((await leadA.delete(url(mover.id, courseA))).status).toBe(404);
    expect((await rows())[0]).toMatchObject({ due: null, revoked_at: null });
    expect((await admin.delete(url(mover.id, courseA))).status).toBe(204);
    await q('DELETE FROM users WHERE id = ?', [mover.id]);
  });
});

describe('giving and removing bundles (FR-ASN-01, L2, L3)', () => {
  test('a lead gives company-wide and own-team bundles to their member only', async () => {
    const company = await createBundle('Onboarding');
    const ownTeam = await createBundle('Team A starters', w.teamA.id);
    const otherTeam = await createBundle('Team B starters', w.teamB.id);
    expect((await leadA.put(bundleUrl(w.learner.id, company), { dueDate: '2027-01-15' })).status).toBe(200);
    expect((await leadA.put(bundleUrl(w.learner.id, ownTeam), {})).status).toBe(200);
    expect((await leadA.put(bundleUrl(w.learner.id, otherTeam), {})).status).toBe(404);
    expect((await leadA.put(bundleUrl(memberB.id, company), {})).status).toBe(404);
    expect((await learner.put(bundleUrl(w.learner.id, company), {})).status).toBe(403);
    expect((await request(t.app).put(bundleUrl(w.learner.id, company)).send({})).status).toBe(401);
    expect((await bundleRows()).map((r) => [r.user_id, r.bundle_id, r.due, r.by_admin])).toEqual([
      [w.learner.id, company, '2027-01-15', 0], [w.learner.id, ownTeam, null, 0],
    ]);
    expect((await leadB.delete(bundleUrl(w.learner.id, company))).status).toBe(404);
    expect((await leadA.delete(bundleUrl(w.learner.id, company))).status).toBe(204);
    expect((await bundleRows())[0].revoked_at).not.toBeNull();
  });

  test('a lead cannot change or remove a bundle an admin gave', async () => {
    const company = await createBundle('Onboarding');
    expect((await admin.put(bundleUrl(w.learner.id, company), { dueDate: '2027-01-15' })).status).toBe(200);
    expect((await leadA.put(bundleUrl(w.learner.id, company), {})).status).toBe(409);
    expect((await leadA.delete(bundleUrl(w.learner.id, company))).status).toBe(409);
    expect((await bundleRows())[0]).toMatchObject({ due: '2027-01-15', by_admin: 1, revoked_at: null });
  });
});

describe('what the screens receive', () => {
  test('a lead sees their own members only, with what they may change', async () => {
    await admin.put(url(w.learner.id, courseA), {});
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    const { body, text } = await leadA.get('/api/assignments/people');
    expect(body.people.map((p) => p.id).sort()).toEqual([w.leadA.id, w.learner.id].sort());
    const person = body.people.find((p) => p.id === w.learner.id);
    expect(person.courses).toEqual(expect.arrayContaining([
      { courseId: courseA, title: 'Course A', dueDate: null, canChange: false },
      { courseId: courseB, title: 'Course B', dueDate: '2027-01-15', canChange: true },
    ]));
    expect(text).not.toContain(memberB.email);
  });

  test('a lead is told neither another team\'s unpublished course nor a member\'s other teams', async () => {
    const shared = await createUser(t.db);
    await addMember(t.db, w.teamA.id, shared.id);
    await addMember(t.db, w.teamB.id, shared.id);
    await admin.put(url(shared.id, unpublishedB), {});
    const mine = await leadA.get('/api/assignments/people');
    expect(mine.text).not.toContain('Secret plan B');
    expect(mine.body.people.find((p) => p.id === shared.id)).toMatchObject({ teams: [w.teamA.name], courses: [] });
    for (const viewer of [leadB, admin]) {
      const { body } = await viewer.get('/api/assignments/people');
      expect(body.people.find((p) => p.id === shared.id).courses.map((c) => c.title)).toEqual(['Secret plan B']);
    }
    await q('DELETE FROM users WHERE id = ?', [shared.id]);
  });

  test('the people list is refused to learners and signed out', async () => {
    expect((await learner.get('/api/assignments/people')).status).toBe(403);
    expect((await request(t.app).get('/api/assignments/people')).status).toBe(401);
    expect((await request(t.app).get('/api/assignments/options')).status).toBe(401);
  });

  test('options list what the person may assign, and no unpublished course of another team', async () => {
    await createBundle('Team B starters', w.teamB.id);
    const company = await createBundle('Onboarding');
    await q('INSERT INTO bundle_courses (bundle_id, course_id, position) VALUES (?, ?, 1)', [company, courseA]);
    const mine = await leadA.get('/api/assignments/options');
    expect(mine.body.courses.map((c) => c.title).sort()).toEqual(['Course A', 'Course B']);
    expect(mine.body.courses.every((c) => c.published)).toBe(true);
    expect(mine.body.teams.map((x) => x.id)).toEqual([w.teamA.id]);
    expect(mine.body.bundles).toEqual([{ id: company, name: 'Onboarding', teamId: null, teamName: null, courseIds: [courseA], hiddenCourses: 0, editable: false }]);
    expect(mine.text).not.toContain('Secret plan B');
    const all = (await admin.get('/api/assignments/options')).body.courses;
    expect(all).toHaveLength(3);
    expect(all.find((c) => c.id === unpublishedB).published).toBe(false);
    expect((await learner.get('/api/assignments/options')).status).toBe(403);
  });
});

describe('what a lead cannot see, they cannot remove or detect (FR-ASN-01, L1, L2)', () => {
  let shared;
  beforeEach(async () => {
    shared = await createUser(t.db);
    await addMember(t.db, w.teamA.id, shared.id);
    await addMember(t.db, w.teamB.id, shared.id);
  });
  afterEach(async () => { await q('DELETE FROM users WHERE id = ?', [shared.id]); });

  test('another team\'s unpublished course answers 404 whether a lead gave it, an admin did, or nobody did', async () => {
    const byAdmin = await createCourse(t.db, w.teamB.id, 'Admin secret B');
    const notHeld = await createCourse(t.db, w.teamB.id, 'Unheld secret B');
    expect((await leadB.put(url(shared.id, unpublishedB), {})).status).toBe(200);
    expect((await admin.put(url(shared.id, byAdmin), {})).status).toBe(200);
    for (const courseId of [unpublishedB, byAdmin, notHeld]) expect((await leadA.delete(url(shared.id, courseId))).status).toBe(404);
    expect((await rows()).map((r) => r.revoked_at)).toEqual([null, null]);
    expect((await leadB.delete(url(shared.id, unpublishedB))).status).toBe(204);   // their own course
  });

  test('another team\'s bundle is neither listed nor removable', async () => {
    const leadMade = await createBundle('Team B starters', w.teamB.id);
    const adminMade = await createBundle('Team B advanced', w.teamB.id);
    const company = await createBundle('Onboarding');
    expect((await leadB.put(bundleUrl(shared.id, leadMade), {})).status).toBe(200);
    expect((await admin.put(bundleUrl(shared.id, adminMade), {})).status).toBe(200);
    expect((await admin.put(bundleUrl(shared.id, company), {})).status).toBe(200);
    const mine = await leadA.get('/api/assignments/people');
    expect(mine.text).not.toContain('Team B');
    expect(mine.body.people.find((p) => p.id === shared.id).bundles.map((b) => b.name)).toEqual(['Onboarding']);
    expect((await leadA.delete(bundleUrl(shared.id, leadMade))).status).toBe(404);
    expect((await leadA.delete(bundleUrl(shared.id, adminMade))).status).toBe(404);
    expect((await bundleRows()).map((r) => r.revoked_at)).toEqual([null, null, null]);
    for (const viewer of [leadB, admin]) {
      const { body } = await viewer.get('/api/assignments/people');
      expect(body.people.find((p) => p.id === shared.id).bundles.map((b) => b.name)).toEqual(['Onboarding', 'Team B advanced', 'Team B starters']);
    }
    expect((await admin.delete(bundleUrl(shared.id, leadMade))).status).toBe(204);
  });

  test('another team\'s course that a lead assigned stays listed and removable once archived', async () => {
    expect((await leadA.put(url(w.learner.id, courseB), {})).status).toBe(200);
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseB]);
    const { body } = await leadA.get('/api/assignments/people');
    expect(body.people.find((p) => p.id === w.learner.id).courses.map((c) => c.courseId)).toEqual([courseB]);
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(204);
  });
});

describe('requests at the same moment (FR-ASN-01, L5)', () => {
  test('different people assigning to different people for the first time do not deadlock', async () => {
    // New people each time, so their rows all go into the same last gap of the index; reading a missing row FOR UPDATE
    // before inserting it would lock that gap in each request, and the inserts would deadlock. Deleting the rows between
    // rounds instead would leave deleted keys that InnoDB has not purged yet, which the app never has (it keeps rows).
    const everyone = [];
    let people;
    try {
      for (let round = 0; round < 4; round += 1) {
        if (round % 2 === 0) {                                     // odd rounds change the rows just made
          people = await Promise.all([1, 2, 3, 4].map(() => createUser(t.db, { role: 'learner' })));
          everyone.push(...people.map((p) => p.id));
          await addMember(t.db, w.teamA.id, people[2].id);
          await addMember(t.db, w.teamB.id, people[3].id);
        }
        const answers = await race(t.dbConfig, [['SELECT id FROM courses WHERE id = ? FOR UPDATE', [courseA]]], [
          () => admin.put(url(people[0].id, courseA), {}), () => admin2.put(url(people[1].id, courseA), {}),
          () => leadA.put(url(people[2].id, courseA), {}), () => leadB.put(url(people[3].id, courseA), {}),
        ]);
        expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
      }
      expect(await q('SELECT COUNT(*) AS n FROM assignments')).toEqual([{ n: 8 }]);
    } finally {
      // Team members outlive this test, so they go even when it fails.
      if (everyone.length) await q(`DELETE FROM team_members WHERE user_id IN (${everyone.map(() => '?').join(',')})`, everyone);
    }
  });

  test('a holding saved by someone else after the transaction began is seen, not read as missing (L3)', async () => {
    const scope = { userId: w.leadA.id, isAdmin: false, teamIds: [w.teamA.id] };
    const args = { scope, userId: w.learner.id, targetId: courseA };
    await t.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM users');   // a plain read fixes what later plain reads would see
      expect((await admin.put(url(w.learner.id, courseA), {})).status).toBe(200);
      expect(await removeHolding(tx, 'course', args)).toBe('locked');
      expect(await setHolding(tx, 'course', { ...args, dueDate: null })).toBe('locked');
    });
  });

  test('several assignments of one course to one person leave one row and no error', async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      (i % 2 ? admin : admin2).put(url(w.learner.id, courseA), { dueDate: `2027-01-1${i}` })));
    expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200));
    expect(await rows()).toHaveLength(1);
  });

  test('assigning and removing at the same moment never fails', async () => {
    await leadA.put(url(w.learner.id, courseA), {});
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      i % 2 ? leadA.delete(url(w.learner.id, courseA)) : leadA.put(url(w.learner.id, i % 4 ? courseA : courseB), {})));
    for (const answer of answers) expect([200, 204, 404]).toContain(answer.status);
    expect(await rows()).toHaveLength(2);
  });

  test('assigning a course to someone who is saving something into it does not deadlock', async () => {
    // Adding a lesson or a course SOP locks the course row, then share-locks the author through a foreign key.
    let pending;
    await t.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM courses WHERE id = ? FOR UPDATE', [courseA]);
      pending = admin.put(url(w.leadA.id, courseA), {}).then((res) => res);
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      await tx.query('SELECT id FROM users WHERE id = ? LOCK IN SHARE MODE', [w.leadA.id]);
    });
    expect((await pending).status).toBe(200);
  });

  test('two people assigning to each other do not deadlock', async () => {
    // Each locks the person it assigns to, then share-locks its own row for the audit entry: without also locking the
    // actor first, in id order, the two cross. The first round creates the rows, the second changes them.
    for (let round = 0; round < 2; round += 1) {
      const answers = await race(t.dbConfig, [['SELECT id FROM courses WHERE id IN (?, ?) FOR UPDATE', [courseA, courseB]]], [
        () => admin.put(url(secondAdmin.id, courseA), {}), () => admin2.put(url(w.admin.id, courseA), {}),
        () => admin.put(url(secondAdmin.id, courseB), {}), () => admin2.put(url(w.admin.id, courseB), {}),
      ]);
      expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
    }
    expect(await rows()).toHaveLength(4);
  });
});
