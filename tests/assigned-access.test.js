import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { materialsDir } from '../server/storage.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadB, courseId, lesson, reading, sop, person, client;
const q = (sql, params) => t.db.query(sql, params);
let files = 0;

async function material(owner, id, { type = 'sop', name = 'guide.txt', ext = 'txt' } = {}) {
  files += 1;
  const stored = `${files.toString(16).padStart(32, '0')}.${ext}`;
  await writeFile(path.join(await materialsDir(t.config.uploadDir), stored), 'content');
  const result = await q(
    `INSERT INTO materials (${owner}, type, stored_name, original_name, mime, size, caption, position, status)
     VALUES (?, ?, ?, ?, ?, 7, 'cap', ?, 'ready')`,
    [id, type, stored, name, ext === 'png' ? 'image/png' : 'text/plain', files]);
  return result.insertId;
}
async function publish({ lessonId, versionId }) {
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}
const video = (versionId, name) =>
  q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', 60)", [versionId, `as_${name}`, name]);

/** A person on no team, signed in. */
async function teamless(role = 'learner') {
  const user = await createUser(t.db, { role });
  return { person: user, client: await signedIn(t.app, user.email) };
}

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, leadB] = await Promise.all([w.admin, w.leadB].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });

let round = 0;
beforeEach(async () => {
  round += 1;
  await q('DELETE FROM bundles');
  await q('DELETE FROM courses');
  await q('DELETE FROM video_progress');
  await q('DELETE FROM material_reads');
  courseId = await createCourse(t.db, w.teamA.id, 'Pre-Setup basics');
  lesson = await createLesson(t.db, courseId, 'Watch this');
  await publish(lesson);
  await video(lesson.versionId, `pb_${round}`);
  // An SOP lesson: reading its document completes it, and that completion is kept.
  reading = await createLesson(t.db, courseId, 'Read this', 'sop');
  await publish(reading);
  sop = await material('lesson_version_id', reading.versionId);
  ({ person, client } = await teamless());
  t.video.calls.length = 0;
});

const assignmentUrl = (userId, course = courseId) => `/api/assignments/users/${userId}/courses/${course}`;
const assign = async (userId, course = courseId, dueDate = null) => {
  const res = await admin.put(assignmentUrl(userId, course), { dueDate });
  expect(res.status).toBe(200);
};
const unassign = async (userId, course = courseId) => expect((await admin.delete(assignmentUrl(userId, course))).status).toBe(204);
const makeBundle = async (courseIds) => {
  const res = await admin.post('/api/bundles', { name: `Bundle ${round}`, courseIds });
  expect(res.status).toBe(201);
  return res.body.bundle.id;
};
const holdingUrl = (userId, bundleId) => `/api/assignments/users/${userId}/bundles/${bundleId}`;
const giveBundle = async (userId, bundleId, dueDate = null) => expect((await admin.put(holdingUrl(userId, bundleId), { dueDate })).status).toBe(200);

/** The status of every learner endpoint for one course, asked by one person. */
async function statuses(who, { course = courseId, lessonId = lesson.lessonId, file = sop } = {}) {
  const get = async (url) => (await who.get(url)).status;
  return {
    course: await get(`/api/learn/courses/${course}`),
    lesson: await get(`/api/learn/lessons/${lessonId}`),
    transcript: await get(`/api/learn/lessons/${lessonId}/transcript`),
    playback: await get(`/api/learn/lessons/${lessonId}/playback`),
    view: (await who.get(`/api/learn/materials/${file}/view`).set('X-ITH-Reader', '1')).status,   // the SOP reader (FR-DOC-01)
    watched: (await who.post(`/api/progress/lessons/${lessonId}/watched`, { ranges: [[0, 12]], position: 12 })).status,
    read: (await who.post(`/api/progress/materials/${file}/read`, {})).status,
  };
}
const all = (status) => ({ course: status, lesson: status, transcript: status, playback: status, view: status, watched: status, read: status });
const listed = async (who) => (await who.get('/api/learn/courses')).body.courses.map((c) => c.id);

const progressRows = async (userId) => ({
  video: await q('SELECT mux_asset_id, percent, last_position FROM video_progress WHERE user_id = ?', [userId]),
  reads: await q('SELECT stored_name FROM material_reads WHERE user_id = ?', [userId]),
  lessons: await q('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [userId]),
});
const closed = async (who) => {
  expect(await listed(who)).toEqual([]);
  expect(await statuses(who)).toEqual(all(404));
};
const open = async (who) => {
  expect(await listed(who)).toEqual([courseId]);
  expect(await statuses(who)).toEqual(all(200));
};

describe('a direct assignment (FR-ASN-01)', () => {
  test('without one every learner endpoint is closed to a person on no team, and nothing is saved', async () => {
    await closed(client);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    expect(await progressRows(person.id)).toEqual({ video: [], reads: [], lessons: [] });
  });

  test('with one every learner endpoint is open', async () => {
    await assign(person.id);
    await open(client);
    expect((await client.get(`/api/learn/courses/${courseId}`)).body.course).toMatchObject({ id: courseId, teamId: w.teamA.id });
  });

  test('removal closes it on the next request and keeps the progress, which assigning again shows', async () => {
    await assign(person.id);
    await open(client);
    const before = await progressRows(person.id);
    expect(before.video).toHaveLength(1);
    expect(before.reads).toHaveLength(1);
    expect(before.lessons).toEqual([{ lesson_id: reading.lessonId }]);
    const shown = (await client.get(`/api/learn/lessons/${lesson.lessonId}`)).body;

    await unassign(person.id);
    t.video.calls.length = 0;
    await closed(client);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    expect(await progressRows(person.id)).toEqual(before);

    await assign(person.id);
    const again = (await client.get(`/api/learn/lessons/${lesson.lessonId}`)).body;
    expect(again.lesson.video).toMatchObject({ percent: 20, resumeAt: 12 });
    expect(again).toEqual(shown);
    expect((await client.get(`/api/learn/lessons/${reading.lessonId}`)).body.sops[0].read).toBe(true);
  });

  test('opens that course to that person only', async () => {
    const second = await createCourse(t.db, w.teamA.id, 'Not assigned');
    const other = await createLesson(t.db, second, 'Other lesson');
    await publish(other);
    await video(other.versionId, `pb_other_${round}`);
    const file = await material('lesson_version_id', other.versionId);
    const someone = await teamless();
    await assign(person.id);

    expect(await listed(client)).toEqual([courseId]);
    expect(await statuses(client, { course: second, lessonId: other.lessonId, file })).toEqual(all(404));
    await closed(someone.client);
    expect((await request(t.app).get(`/api/learn/courses/${courseId}`)).status).toBe(401);
  });

  test('training stays with a person who leaves the team (L8)', async () => {
    await addMember(t.db, w.teamA.id, person.id);
    await assign(person.id);
    await q('DELETE FROM team_members WHERE user_id = ?', [person.id]);
    await open(client);
  });
});

describe('through a bundle (FR-ASN-02)', () => {
  test('holding it opens every learner endpoint, and removal closes them and keeps the progress', async () => {
    const bundleId = await makeBundle([courseId]);
    await closed(client);                          // the bundle exists but this person does not hold it
    await giveBundle(person.id, bundleId);
    await open(client);
    const before = await progressRows(person.id);
    expect(before.lessons).toHaveLength(1);

    expect((await admin.delete(holdingUrl(person.id, bundleId))).status).toBe(204);
    await closed(client);
    expect(await progressRows(person.id)).toEqual(before);

    await giveBundle(person.id, bundleId);
    expect((await client.get(`/api/learn/lessons/${lesson.lessonId}`)).body.lesson.video.percent).toBe(20);
  });

  test('a course added to the bundle later reaches its holders, and removing it closes it', async () => {
    const bundleId = await makeBundle([]);
    await giveBundle(person.id, bundleId);
    await closed(client);
    expect((await admin.patch(`/api/bundles/${bundleId}`, { courseIds: [courseId] })).status).toBe(200);
    await open(client);
    expect((await admin.patch(`/api/bundles/${bundleId}`, { courseIds: [] })).status).toBe(200);
    await closed(client);
    expect((await progressRows(person.id)).lessons).toHaveLength(1);
  });

  test('deleting the bundle ends access through it and keeps the progress (L9)', async () => {
    const bundleId = await makeBundle([courseId]);
    await giveBundle(person.id, bundleId);
    await open(client);
    const before = await progressRows(person.id);
    expect((await admin.delete(`/api/bundles/${bundleId}`, { confirm: true })).status).toBe(204);
    await closed(client);
    expect(await progressRows(person.id)).toEqual(before);
  });

  test('either route is enough on its own', async () => {
    const bundleId = await makeBundle([courseId]);
    await giveBundle(person.id, bundleId);
    await assign(person.id);
    await unassign(person.id);
    await open(client);
    await assign(person.id);
    expect((await admin.delete(holdingUrl(person.id, bundleId))).status).toBe(204);
    await open(client);
  });
});

describe('an assignment gives no more than the published content', () => {
  const routes = {
    'a direct assignment': async (userId, course) => assign(userId, course),
    'a bundle': async (userId, course) => giveBundle(userId, await makeBundle([course])),
  };

  for (const [name, give] of Object.entries(routes)) {
    test(`${name} never opens a draft`, async () => {
      const draft = await createLesson(t.db, courseId, 'Secret draft lesson');
      await video(draft.versionId, `pb_draft_${round}`);
      const file = await material('lesson_version_id', draft.versionId);
      await give(person.id, courseId);
      const result = await statuses(client, { lessonId: draft.lessonId, file });
      expect(result).toEqual({ ...all(404), course: 200 });
      expect((await client.get(`/api/learn/courses/${courseId}`)).text).not.toContain('Secret draft');
      expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    });

    test(`${name} opens a course with nothing published only once a lesson is published (L9)`, async () => {
      const empty = await createCourse(t.db, w.teamA.id, 'Nothing yet');
      const first = await createLesson(t.db, empty, 'First lesson');
      await video(first.versionId, `pb_first_${round}`);
      const file = await material('lesson_version_id', first.versionId);
      await give(person.id, empty);
      const target = { course: empty, lessonId: first.lessonId, file };
      expect(await listed(client)).toEqual([]);
      expect(await statuses(client, target)).toEqual(all(404));
      await publish(first);
      expect(await listed(client)).toEqual([empty]);
      expect(await statuses(client, target)).toEqual(all(200));
    });

    test(`${name} never opens an archived course`, async () => {
      await give(person.id, courseId);
      await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseId]);
      await closed(client);
      expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    });
  }

  test('and never the management endpoints', async () => {
    await assign(person.id);
    await assign(w.leadB.id);
    await giveBundle(person.id, await makeBundle([courseId]));
    const managed = [`/api/courses/${courseId}`, `/api/materials/${sop}/download`, `/api/lessons/${lesson.lessonId}/playback`];
    for (const url of managed) {
      expect((await client.get(url)).status).toBe(403);
      expect((await leadB.get(url)).status).toBe(404);     // a lead of another team takes it like anyone else
    }
    expect((await client.patch(`/api/courses/${courseId}`, { title: 'Mine now' })).status).toBe(403);
    expect((await leadB.patch(`/api/courses/${courseId}`, { title: 'Mine now' })).status).toBe(404);
    expect((await leadB.get(`/api/learn/courses/${courseId}`)).status).toBe(200);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });
});

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** The due fields of the course object on the three responses that carry one. */
async function due(who, course = courseId, lessonId = lesson.lessonId) {
  const pick = ({ dueDate, overdue }) => ({ dueDate, overdue });
  const fromList = (await who.get('/api/learn/courses')).body.courses.find((c) => c.id === course);
  const fromCourse = (await who.get(`/api/learn/courses/${course}`)).body.course;
  const fromLesson = (await who.get(`/api/learn/lessons/${lessonId}`)).body.course;
  expect(pick(fromCourse)).toEqual(pick(fromList));
  expect(pick(fromLesson)).toEqual(pick(fromList));
  return pick(fromList);
}

describe('due dates (spec section 10, L6)', () => {
  test('the earliest date from any route applies', async () => {
    const bundleId = await makeBundle([courseId]);
    await assign(person.id, courseId, '2027-03-01');
    await giveBundle(person.id, bundleId, '2027-01-10');
    expect(await due(client)).toEqual({ dueDate: '2027-01-10', overdue: false });

    await assign(person.id, courseId, '2027-01-02');
    expect((await due(client)).dueDate).toBe('2027-01-02');

    // A removed holding no longer counts.
    await unassign(person.id);
    expect((await due(client)).dueDate).toBe('2027-01-10');
    await assign(person.id, courseId, '2027-03-01');
    expect((await admin.delete(holdingUrl(person.id, bundleId))).status).toBe(204);
    expect((await due(client)).dueDate).toBe('2027-03-01');
  });

  test('a route without a date does not hide the other route\'s date', async () => {
    await assign(person.id);
    await giveBundle(person.id, await makeBundle([courseId]), '2027-01-10');
    expect((await due(client)).dueDate).toBe('2027-01-10');
  });

  test('no date is null, for an assigned person and for a team member without an assignment', async () => {
    await assign(person.id);
    expect(await due(client)).toEqual({ dueDate: null, overdue: false });
    const member = await signedIn(t.app, w.learner.email);
    expect(await due(member)).toEqual({ dueDate: null, overdue: false });
  });

  test('each date belongs to its own person and course', async () => {
    const second = await createCourse(t.db, w.teamA.id, 'Second');
    const other = await createLesson(t.db, second, 'Second lesson');
    await publish(other);
    const someone = await teamless();
    await assign(person.id, courseId, '2027-03-01');
    await assign(person.id, second);
    await assign(someone.person.id, courseId, '2027-01-01');
    await assign(someone.person.id, second, '2027-02-02');
    expect((await due(client)).dueDate).toBe('2027-03-01');
    expect((await due(client, second, other.lessonId)).dueDate).toBeNull();
    expect((await due(someone.client, second, other.lessonId)).dueDate).toBe('2027-02-02');
  });

  test('a team member who also has a date sees it', async () => {
    await assign(w.learner.id, courseId, '2027-03-01');
    const member = await signedIn(t.app, w.learner.email);
    expect((await due(member)).dueDate).toBe('2027-03-01');
  });

  test('due yesterday and not complete is overdue; due today is not', async () => {
    const [yesterday, today] = [day(-1), day(0)];
    await assign(person.id, courseId, yesterday);
    expect(await due(client)).toEqual({ dueDate: yesterday, overdue: true });
    await assign(person.id, courseId, today);
    expect(await due(client)).toEqual({ dueDate: today, overdue: false });
  });

  test('with every required lesson complete it is not overdue; an optional one left over does not count', async () => {
    const yesterday = day(-1);
    await assign(person.id, courseId, yesterday);
    expect((await client.post(`/api/progress/materials/${sop}/read`, {})).status).toBe(200);
    expect((await due(client)).overdue).toBe(true);          // the video lesson is still to do
    await q('UPDATE lessons SET is_required = 0 WHERE id = ?', [lesson.lessonId]);
    expect(await due(client)).toEqual({ dueDate: yesterday, overdue: false });
    await q('UPDATE lessons SET is_required = 1 WHERE id = ?', [lesson.lessonId]);
    await q('INSERT INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [person.id, lesson.lessonId, lesson.versionId]);
    expect(await due(client)).toEqual({ dueDate: yesterday, overdue: false });
  });

  test('the day turns at midnight UTC', async () => {
    await assign(person.id, courseId, '2026-03-01');
    try {
      vi.useFakeTimers({ toFake: ['Date'] });                 // a past date, so that the session cookie stays good
      vi.setSystemTime(new Date('2026-03-01T23:59:00Z'));
      expect((await due(client)).overdue).toBe(false);
      vi.setSystemTime(new Date('2026-03-02T00:01:00Z'));
      expect((await due(client)).overdue).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
