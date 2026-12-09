import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { trainingPairs } from '../server/services/learning.js';
import { myTraining } from '../server/services/reports.js';
import { createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, assign, day, markFileRead, publish, watch } from './helpers/training.js';

let t, w, admin, learner, leadA;
const q = (sql, params) => t.db.query(sql, params);
let n = 0;

/** A published course with one video lesson per title. */
async function course(teamId, title, lessons = ['One']) {
  const id = await createCourse(t.db, teamId, title);
  const made = [];
  for (const name of lessons) {
    n += 1;
    const lesson = await createLesson(t.db, id, name);
    await addVideo(t.db, lesson.versionId, `as_${n}`);
    await publish(t.db, lesson);
    made.push({ ...lesson, assetId: `as_${n}` });
  }
  return { id, lessons: made };
}
/** A published course of SOP lessons, each holding one document. */
async function sopCourse(teamId, title, lessons = ['One']) {
  const id = await createCourse(t.db, teamId, title);
  const made = [];
  for (const name of lessons) {
    const lesson = await createLesson(t.db, id, name, 'sop');
    const stored = await addSop(t.db, 'lesson_version_id', lesson.versionId);
    await publish(t.db, lesson);
    made.push({ ...lesson, stored });
  }
  return { id, lessons: made };
}
const me = async (client) => (await client.get('/api/progress/me').expect(200)).body;

/** Gives a person a new bundle of these courses. Returns the bundle id. */
async function giveBundle(userId, courseIds, { dueDate = null, revoked = false } = {}) {
  const bundle = (await q("INSERT INTO bundles (name) VALUES ('Starter')")).insertId;
  for (const [position, courseId] of courseIds.entries()) {
    await q('INSERT INTO bundle_courses (bundle_id, course_id, position) VALUES (?, ?, ?)', [bundle, courseId, position + 1]);
  }
  await q(`INSERT INTO user_bundles (user_id, bundle_id, due_date, revoked_at) VALUES (?, ?, ?, ${revoked ? 'UTC_TIMESTAMP(3)' : 'NULL'})`,
    [userId, bundle, dueDate]);
  return bundle;
}

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, learner, leadA] = await Promise.all([w.admin, w.learner, w.leadA].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['assignments', 'user_bundles', 'bundles', 'courses', 'video_progress', 'material_reads']) await q(`DELETE FROM ${table}`);
});

test('signed out gets 401', async () => {
  await request(t.app).get('/api/progress/me').expect(401);
});

test('lists team and assigned courses, most urgent first (FR-PRG-04, N2)', async () => {
  const done = await course(w.teamA.id, 'Done');
  await course(w.teamA.id, 'Fresh');
  const started = await course(w.teamA.id, 'Started', ['One', 'Two']);
  const late = await course(w.teamB.id, 'Late');
  const soon = await course(w.teamB.id, 'Soon');
  await course(w.teamB.id, 'Not mine');
  await watch(t.db, w.learner.id, done.lessons[0].assetId, 100);
  await watch(t.db, w.learner.id, started.lessons[0].assetId, 30);
  await assign(t.db, w.learner.id, late.id, day(-1));
  await assign(t.db, w.learner.id, soon.id, day(7));
  const body = await me(learner);
  expect(body.courses.map((c) => [c.title, c.status])).toEqual([
    ['Late', 'overdue'], ['Soon', 'due_soon'], ['Started', 'in_progress'], ['Fresh', 'not_started'], ['Done', 'completed'],
  ]);
  expect(body.counts).toEqual({ courses: 5, completed: 1, dueSoon: 1 });
  expect(body.courses[0]).toMatchObject({ id: late.id, teamId: w.teamB.id, teamName: w.teamB.name, dueDate: day(-1), progress: { completed: 0, total: 1, percent: 0 } });
});

test('never lists a course the person cannot open (FR-PRG-04, FR-ASN-01, FR-ASN-02)', async () => {
  const team = await course(w.teamA.id, 'Team');
  const archived = await course(w.teamA.id, 'Archived team');
  const archivedHeld = await course(w.teamB.id, 'Archived held');
  await q("UPDATE courses SET status = 'archived' WHERE id IN (?, ?)", [archived.id, archivedHeld.id]);
  const unpublished = await createCourse(t.db, w.teamA.id, 'Unpublished team');
  await createLesson(t.db, unpublished, 'Draft');
  const unpublishedHeld = await createCourse(t.db, w.teamB.id, 'Unpublished held');
  await createLesson(t.db, unpublishedHeld, 'Draft');
  const removed = await course(w.teamB.id, 'Removed assignment');
  const removedBundle = await course(w.teamB.id, 'Removed bundle');
  const takenOut = await course(w.teamB.id, 'Taken out of the bundle');
  const bundled = await course(w.teamB.id, 'Bundled');
  await course(w.teamB.id, 'Other team');
  await assign(t.db, w.learner.id, archivedHeld.id, day(-3));
  await assign(t.db, w.learner.id, unpublishedHeld, day(-3));
  await assign(t.db, w.learner.id, removed.id, day(-3));
  await q('UPDATE assignments SET revoked_at = UTC_TIMESTAMP(3) WHERE course_id = ?', [removed.id]);
  await giveBundle(w.learner.id, [removedBundle.id], { dueDate: day(-3), revoked: true });
  const bundle = await giveBundle(w.learner.id, [takenOut.id, bundled.id, archivedHeld.id], { dueDate: day(20) });
  await q('DELETE FROM bundle_courses WHERE bundle_id = ? AND course_id = ?', [bundle, takenOut.id]);

  const body = await me(learner);
  expect(body.courses.map((c) => [c.title, c.dueDate])).toEqual([['Bundled', day(20)], ['Team', null]]);
  // The same courses as the learner pages open to a person who is not an admin.
  const open = (await learner.get('/api/learn/courses').expect(200)).body.courses;
  expect(body.courses.map((c) => c.id).sort()).toEqual(open.map((c) => c.id).sort());
  expect(open.map((c) => c.id).sort()).toEqual([team.id, bundled.id].sort());
});

test('the earliest due date from any route applies (spec section 10)', async () => {
  const one = await course(w.teamA.id, 'Held twice');
  await assign(t.db, w.learner.id, one.id, day(30));
  await giveBundle(w.learner.id, [one.id], { dueDate: day(3) });
  expect((await me(learner)).courses.map((c) => [c.dueDate, c.status])).toEqual([[day(3), 'due_soon']]);
});

test('due in eight days is not due soon; due today is not overdue', async () => {
  const later = await course(w.teamB.id, 'Later');
  const now = await course(w.teamB.id, 'Today');
  await assign(t.db, w.learner.id, later.id, day(8));
  await assign(t.db, w.learner.id, now.id, day(0));
  expect((await me(learner)).courses.map((c) => [c.title, c.status])).toEqual([['Today', 'due_soon'], ['Later', 'not_started']]);
});

test('an admin sees only what is theirs; a lead sees their own team courses (N2, N4)', async () => {
  await course(w.teamA.id, 'Team A course');
  expect((await me(admin)).courses).toEqual([]);
  expect((await me(leadA)).courses.map((c) => c.title)).toEqual(['Team A course']);
});

test('who is expected to take what: leads, deactivated people and a lead\'s view (N1, N4, N5)', async () => {
  const a = await course(w.teamA.id, 'A');
  const b = await course(w.teamB.id, 'B');
  const gone = await createUser(t.db, { status: 'deactivated' });
  const invited = await createUser(t.db, { status: 'invited' });
  const outsider = await createUser(t.db);
  for (const user of [gone, invited, outsider]) await assign(t.db, user.id, b.id);
  await assign(t.db, w.learner.id, b.id);
  const named = (pairs) => pairs.map((p) => `${p.userId}:${p.courseId}`).sort();
  const pair = (user, one) => `${user.id}:${one.id}`;

  expect(named(await trainingPairs(t.db))).toEqual(
    [pair(w.learner, a), pair(w.learner, b), pair(invited, b), pair(outsider, b)].sort());
  // Team A's lead: team A's courses, and everything team A's members take.
  expect(named(await trainingPairs(t.db, { scopeTeamIds: [w.teamA.id] }))).toEqual([pair(w.learner, a), pair(w.learner, b)].sort());
  expect(await trainingPairs(t.db, { scopeTeamIds: [] })).toEqual([]);
  expect(await trainingPairs(t.db, { userIds: [] })).toEqual([]);
});

test('a course with no required lesson is listed as optional (N6)', async () => {
  const extra = await course(w.teamA.id, 'Extra');
  await q('UPDATE lessons SET is_required = 0 WHERE course_id = ?', [extra.id]);
  const body = await me(learner);
  expect(body.courses[0].status).toBe('optional');
  expect(body.counts.completed).toBe(0);
});

test('resume points at the unfinished lesson touched last, and stores earned completions', async () => {
  const one = await course(w.teamA.id, 'One', ['First', 'Second', 'Third']);
  expect((await me(learner)).resume).toBeNull();
  await watch(t.db, w.learner.id, one.lessons[0].assetId, 100);
  await watch(t.db, w.learner.id, one.lessons[2].assetId, 10);
  await watch(t.db, w.learner.id, one.lessons[1].assetId, 20);
  await q('UPDATE video_progress SET updated_at = ? WHERE mux_asset_id = ?', ['2026-01-01 00:00:00', one.lessons[1].assetId]);
  const body = await me(learner);
  expect(body.resume).toMatchObject({ lessonId: one.lessons[2].lessonId, lessonTitle: 'Third', number: 3, lessonCount: 3, courseTitle: 'One' });
  expect(await q('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [w.learner.id])).toHaveLength(1);
});

test('once a lesson is finished, the next one is offered (FR-LRN-01)', async () => {
  const one = await course(w.teamA.id, 'Steps', ['First', 'Second', 'Third']);
  await watch(t.db, w.learner.id, one.lessons[0].assetId, 100);
  expect((await me(learner)).resume).toMatchObject({ lessonTitle: 'Second', number: 2, next: true });
  // Part of it watched: it is now being resumed, not offered as new.
  await watch(t.db, w.learner.id, one.lessons[1].assetId, 10);
  await q('UPDATE video_progress SET updated_at = ? WHERE mux_asset_id = ?', ['2026-01-01 00:00:00', one.lessons[0].assetId]);
  expect((await me(learner)).resume).toMatchObject({ lessonTitle: 'Second', next: false });
});

test('after the last lesson, an earlier unfinished one is offered; a finished course offers nothing', async () => {
  const one = await course(w.teamA.id, 'Backwards', ['First', 'Second']);
  await watch(t.db, w.learner.id, one.lessons[1].assetId, 100);
  expect((await me(learner)).resume).toMatchObject({ lessonTitle: 'First', next: true });
  await watch(t.db, w.learner.id, one.lessons[0].assetId, 100);
  expect((await me(learner)).resume).toBeNull();
});

test("reading an SOP lesson's document completes it, and the next lesson is offered", async () => {
  const reading = await sopCourse(w.teamA.id, 'With SOPs', ['First', 'Second']);
  await markFileRead(t.db, w.learner.id, reading.lessons[0].stored);
  const body = await me(learner);
  expect(body.resume).toMatchObject({ lessonTitle: 'Second', next: true });
  expect(body.courses[0].progress).toEqual({ completed: 1, total: 2, percent: 50 });
});

test('a lesson published while the dashboard is being read does not break it', async () => {
  const one = await course(w.teamA.id, 'Growing');
  await watch(t.db, w.learner.id, one.lessons[0].assetId, 10);
  const late = await createLesson(t.db, one.id, 'Late arrival');
  // Publishes between the progress figures and the second reading of the lessons.
  let readings = 0;
  const db = {
    ...t.db,
    async query(sql, params) {
      if (sql.includes('vd.mux_asset_id') && (readings += 1) === 2) await publish(t.db, late);
      return t.db.query(sql, params);
    },
  };
  const body = await myTraining(db, w.learner, 90);
  expect(readings).toBe(2);
  expect(body.resume).toMatchObject({ lessonTitle: 'One' });
});

test('says whether a course has been started, also when it is overdue or due soon (FR-PRG-04)', async () => {
  const untouched = await course(w.teamB.id, 'Late, untouched');
  const begun = await course(w.teamB.id, 'Late, begun');
  const soon = await course(w.teamB.id, 'Soon, untouched');
  const read = await sopCourse(w.teamB.id, 'Soon, SOP read', ['One', 'Two']);
  await assign(t.db, w.learner.id, untouched.id, day(-2));
  await assign(t.db, w.learner.id, begun.id, day(-2));
  await assign(t.db, w.learner.id, soon.id, day(2));
  await assign(t.db, w.learner.id, read.id, day(2));
  await watch(t.db, w.learner.id, begun.lessons[0].assetId, 10);
  await markFileRead(t.db, w.learner.id, read.lessons[0].stored);
  const body = await me(learner);
  expect(Object.fromEntries(body.courses.map((c) => [c.title, [c.status, c.started]]))).toEqual({
    'Late, begun': ['overdue', true], 'Late, untouched': ['overdue', false], 'Soon, SOP read': ['due_soon', true], 'Soon, untouched': ['due_soon', false],
  });
});

test('stores no completion for a course it does not list (FR-PRG-02, N2)', async () => {
  const other = await course(w.teamB.id, 'Open to an admin, but not theirs');
  await watch(t.db, w.admin.id, other.lessons[0].assetId, 100);
  const stored = () => q('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [w.admin.id]);
  expect((await me(admin)).courses).toEqual([]);
  expect(await stored()).toEqual([]);
  // The learner pages do list it for an admin, and keep it there: so there was something to keep.
  await admin.get('/api/learn/courses').expect(200);
  expect(await stored()).toEqual([{ lesson_id: other.lessons[0].lessonId }]);
});
