import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { courseStates } from '../server/services/progress.js';
import { coveredSeconds } from '../server/services/watched.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, leadB, learner, courseId, lesson;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [leadB, learner] = await Promise.all([w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['courses', 'video_progress', 'material_reads', 'rate_limits']) await t.db.query(`DELETE FROM ${table}`);
  courseId = await createCourse(t.db, w.teamA.id);
  lesson = await publishedLesson('First');
});

const q = (sql, params) => t.db.query(sql, params);
async function publish({ lessonId, versionId }) {
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}
async function publishedLesson(title) {
  const made = await createLesson(t.db, courseId, title);
  await publish(made);
  return made;
}
const video = (versionId, asset = 'as_1', seconds = 100) =>
  q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, 'pb', 'ready', ?)", [versionId, asset, seconds]);
let files = 0;
async function sop(owner, id) {
  files += 1;
  const stored = `${files.toString(16).padStart(32, '0')}.txt`;
  const row = await q(`INSERT INTO materials (${owner}, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 's.txt', 'text/plain', 1, ?, 'ready')`, [id, stored, files]);
  return row.insertId;
}
const watch = (ranges, position = 0, target = lesson, client = learner) =>
  client.post(`/api/progress/lessons/${target.lessonId}/watched`, { ranges, position });
const read = (id, client = learner) => client.post(`/api/progress/materials/${id}/read`, {});
/** Pretend the last report was this long ago. */
const age = (seconds) => q('UPDATE video_progress SET reported_at = UTC_TIMESTAMP(3) - INTERVAL ? SECOND', [seconds]);
/** Let this much time pass: unlike age(), anything still owed from an earlier report stays owed. */
const pass = (seconds) => q('UPDATE video_progress SET reported_at = reported_at - INTERVAL ? SECOND', [seconds]);
const completions = async (target = lesson) =>
  Number((await q('SELECT COUNT(*) AS n FROM lesson_progress WHERE user_id = ? AND lesson_id = ?', [w.learner.id, target.lessonId]))[0].n);
const watchedSeconds = async () => coveredSeconds(JSON.parse((await q('SELECT watched_ranges FROM video_progress'))[0].watched_ranges));
const states = () => courseStates(t.db, w.learner.id, courseId, 90);

describe('watched video (FR-PRG-01)', () => {
  test('ranges are merged and stored with the last position', async () => {
    await video(lesson.versionId);
    expect((await watch([[0, 15]], 15)).body).toEqual({ percent: 15, completed: false });
    await age(15);
    expect((await watch([[10, 30]], 30)).body.percent).toBe(30);
    const [row] = await q('SELECT watched_ranges, last_position FROM video_progress');
    expect(JSON.parse(row.watched_ranges)).toEqual([[0, 30]]);
    expect(Number(row.last_position)).toBe(30);
  });

  test('skipping to the end does not complete the lesson', async () => {
    await video(lesson.versionId);
    await watch([[0, 10]], 10);
    await age(60);
    const res = await watch([[95, 100]], 100);
    expect(res.body).toEqual({ percent: 15, completed: false });
    expect(await completions()).toBe(0);
  });

  test('growth faster than twice real time is refused and nothing changes (G5)', async () => {
    await video(lesson.versionId);
    expect((await watch([[0, 100]], 100)).status).toBe(422);        // first report: at most 40 seconds
    await watch([[0, 20]], 20);
    await age(5);
    expect((await watch([[0, 60]], 60)).status).toBe(422);          // 40 more after 5 seconds
    expect((await q('SELECT percent FROM video_progress'))[0].percent).toBe(20);
  });

  test('a refused first report starts the clock, so sending it again later works', async () => {
    await video(lesson.versionId, 'as_1', 1000);
    expect((await watch([[0, 60]], 60)).status).toBe(422);          // e.g. a player that was offline
    expect((await watch([[0, 60]], 60)).status).toBe(422);          // not enough time yet
    await pass(10);
    expect((await watch([[0, 60]], 60)).status).toBe(200);
  });

  test('the margin is used once, not once per report', async () => {
    await video(lesson.versionId, 'as_1', 1000);
    expect((await watch([[0, 40]], 40)).status).toBe(200);          // 2 x 15, plus the whole margin
    expect((await watch([[40, 50]], 50)).status).toBe(422);         // no time has passed: nothing left
    expect((await watch([[0, 40]], 12)).status).toBe(200);          // nothing new is always accepted
    expect((await watch([[40, 50]], 50)).status).toBe(422);         // and does not refill the margin
    expect(await watchedSeconds()).toBe(40);
    await pass(5);
    expect((await watch([[40, 50]], 50)).status).toBe(200);         // 5 seconds pay for 10 of video
    expect((await watch([[50, 60]], 60)).status).toBe(422);
  });

  test('playing at twice the speed, reported every 15 seconds, is never refused', async () => {
    await video(lesson.versionId, 'as_1', 1000);
    expect((await watch([[0, 40]], 40)).status).toBe(200);
    for (let from = 40; from < 190; from += 30) {
      await pass(15);
      expect((await watch([[from, from + 30]], from + 30)).status).toBe(200);
    }
  });

  test('reports sent at the same moment never fail and share one allowance', async () => {
    await video(lesson.versionId, 'as_1', 1000);
    const burst = () => Promise.all(Array.from({ length: 10 }, (_, i) => watch([[100 + i * 20, 110 + i * 20]], 0)));
    const first = (await burst()).map((res) => res.status);          // no row yet: at most 40 seconds in all
    expect(first.filter((status) => status !== 200 && status !== 422)).toEqual([]);
    expect(await watchedSeconds()).toBeGreaterThanOrEqual(10);
    expect(await watchedSeconds()).toBeLessThanOrEqual(40);

    await q('DELETE FROM video_progress');
    expect((await watch([[0, 5]], 5)).status).toBe(200);             // the row exists
    await age(15);
    const second = (await burst()).map((res) => res.status);
    expect(second.filter((status) => status !== 200 && status !== 422)).toEqual([]);
    expect(await watchedSeconds()).toBeLessThanOrEqual(45);          // 5, then at most 2 x 15 + 10
  });

  test('90% completes the lesson once, and it stays complete', async () => {
    await video(lesson.versionId);
    await watch([[0, 40]], 40);
    await age(60);
    expect((await watch([[40, 90]], 90)).body).toEqual({ percent: 90, completed: true });
    await age(60);
    await watch([[0, 5]], 5);
    expect(await completions()).toBe(1);
  });

  test('exactly 90% of an awkward length counts as 90%', async () => {
    await video(lesson.versionId, 'as_1', 1.06);
    expect((await watch([[0, 0.954]], 0.954)).body).toEqual({ percent: 90, completed: true });
  });

  test('bad input is 400; no video is 409', async () => {
    expect((await watch([[0, 5]], 5)).status).toBe(409);
    await video(lesson.versionId);
    expect((await watch('everything', 0)).status).toBe(400);
    expect((await watch([[0, 5]], -1)).status).toBe(400);
    expect((await watch([[0, 5]], 'x')).status).toBe(400);
  });

  test('only content the person can open: other team 404, draft 404, signed out 401', async () => {
    await video(lesson.versionId);
    expect((await watch([[0, 5]], 5, lesson, leadB)).status).toBe(404);
    const draft = await createLesson(t.db, courseId, 'Draft');
    await video(draft.versionId, 'as_draft');
    expect((await watch([[0, 5]], 5, draft)).status).toBe(404);
    expect((await request(t.app).post(`/api/progress/lessons/${lesson.lessonId}/watched`).send({ ranges: [], position: 0 })).status).toBe(401);
    expect(await q('SELECT * FROM video_progress')).toHaveLength(0);
  });

  test('a new version with the same video keeps what was watched (D3, G3)', async () => {
    await video(lesson.versionId);
    await watch([[0, 30]], 30);
    const next = await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, 2, 'Second', 'draft')", [lesson.lessonId]);
    await video(next.insertId);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [lesson.versionId]);
    await publish({ lessonId: lesson.lessonId, versionId: next.insertId });
    await q('DELETE FROM lesson_versions WHERE id = ?', [lesson.versionId]);
    await age(15);
    expect((await watch([[30, 40]], 40)).body.percent).toBe(40);
  });

  test('a lesson completed on an older version stays complete with a new video', async () => {
    await video(lesson.versionId, 'as_1', 20);
    expect((await watch([[0, 20]], 20)).body.completed).toBe(true);
    const next = await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, 2, 'Second', 'draft')", [lesson.lessonId]);
    await video(next.insertId, 'as_new', 100);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [lesson.versionId]);
    await publish({ lessonId: lesson.lessonId, versionId: next.insertId });
    await q('DELETE FROM lesson_versions WHERE id = ?', [lesson.versionId]);
    expect((await watch([[0, 10]], 10)).body).toEqual({ percent: 10, completed: true });
  });
});

describe('SOPs marked as read (FR-PRG-02, G2)', () => {
  test("reading an SOP lesson's document completes that lesson and no other", async () => {
    const second = await publishedLesson('Second');
    const id = await sop('lesson_version_id', lesson.versionId);
    await sop('lesson_version_id', second.versionId);
    expect((await read(id)).body).toEqual({ read: true });
    expect((await read(id)).status).toBe(200);                       // twice is harmless
    expect(await completions(lesson)).toBe(1);
    expect(await completions(second)).toBe(0);
    expect((await states()).lessons.get(second.lessonId).completed).toBe(false);
  });

  test('a lesson with a video and SOPs needs both', async () => {
    await video(lesson.versionId);
    const id = await sop('lesson_version_id', lesson.versionId);
    await watch([[0, 40]], 40);
    await age(60);
    expect((await watch([[40, 95]], 95)).body.completed).toBe(false);
    await read(id);
    expect(await completions()).toBe(1);
  });

  test("the published version's own SOP is needed; a draft's SOP is not, and cannot be read", async () => {
    const own = await sop('lesson_version_id', lesson.versionId);
    const draft = await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, 2, 'Next', 'draft')", [lesson.lessonId]);
    const unpublished = await sop('lesson_version_id', draft.insertId);
    expect((await read(unpublished)).status).toBe(404);
    expect(await completions()).toBe(0);
    await read(own);
    expect(await completions()).toBe(1);
  });

  test('a row that claims two owners cannot be opened, so it does not block completion', async () => {
    const id = await sop('lesson_version_id', lesson.versionId);
    const odd = await sop('lesson_version_id', lesson.versionId);
    await q('UPDATE materials SET course_id = ? WHERE id = ?', [courseId, odd]);
    expect((await read(odd)).status).toBe(404);
    await read(id);
    expect(await completions()).toBe(1);
  });

  test('a replaced SOP must be read again, but a completed lesson stays completed', async () => {
    const old = await sop('lesson_version_id', lesson.versionId);
    await read(old);
    await q('DELETE FROM materials WHERE id = ?', [old]);
    await sop('lesson_version_id', lesson.versionId);
    expect(await completions()).toBe(1);
    const later = await publishedLesson('Later');
    await sop('lesson_version_id', later.versionId);
    expect(await completions(later)).toBe(0);
    expect((await states()).lessons.get(lesson.lessonId)).toMatchObject({ completed: true, sopsRead: 0, sopsTotal: 1 });
    expect((await states()).lessons.get(later.lessonId).completed).toBe(false);
  });

  test('every document of the published version must be read, and the lesson is kept only then', async () => {
    const first = await sop('lesson_version_id', lesson.versionId);
    const second = await sop('lesson_version_id', lesson.versionId);
    await read(first);
    expect((await states()).lessons.get(lesson.lessonId)).toMatchObject({ completed: false, sopsRead: 1, sopsTotal: 2 });
    expect(await completions()).toBe(0);
    await read(second);
    expect((await states()).lessons.get(lesson.lessonId)).toMatchObject({ completed: true, sopsRead: 2, sopsTotal: 2 });
    expect(await completions()).toBe(1);
  });

  test('a lesson with nothing in it counts as complete but is not kept as completed (G6)', async () => {
    const other = await publishedLesson('Other');
    const own = await sop('lesson_version_id', other.versionId);
    await read(own);                                                 // something happens in the course
    expect((await states()).lessons.get(lesson.lessonId).completed).toBe(true);
    expect(await completions(lesson)).toBe(0);
    await sop('lesson_version_id', lesson.versionId);                // the replacement arrives
    expect((await states()).lessons.get(lesson.lessonId).completed).toBe(false);
  });

  test('only SOPs the person can open: screenshot, other team and unknown are 404', async () => {
    const id = await sop('lesson_version_id', lesson.versionId);
    expect((await read(id, leadB)).status).toBe(404);
    const shot = await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'a.png', 'image/png', 1, 1, 'ready')", [lesson.versionId, `${'a'.repeat(32)}.png`]);
    expect((await read(shot.insertId)).status).toBe(404);
    expect((await read(999999)).status).toBe(404);
    expect((await request(t.app).post(`/api/progress/materials/${id}/read`).send({})).status).toBe(401);
    expect(await q('SELECT * FROM material_reads')).toHaveLength(0);
  });
});

describe('the same figures on every screen (FR-PRG-03, FR-LRN-01)', () => {
  const get = async (url) => (await learner.get(url)).body;

  test('courses, course and lesson agree, counting required lessons only', async () => {
    const second = await publishedLesson('Second');
    const optional = await publishedLesson('Optional');
    await q('UPDATE lessons SET is_required = 0 WHERE id = ?', [optional.lessonId]);
    await video(lesson.versionId);
    await video(second.versionId, 'as_2');
    await video(optional.versionId, 'as_3');          // without anything to do it would count as complete (G6)
    await watch([[0, 40]], 40);
    await age(60);
    await watch([[40, 92]], 92);
    await watch([[0, 20]], 20, second);

    const expected = { completed: 1, total: 2, percent: 50 };
    expect((await get('/api/learn/courses')).courses[0].progress).toEqual(expected);
    const course = await get(`/api/learn/courses/${courseId}`);
    expect(course.course.progress).toEqual(expected);
    expect(course.lessons.map((l) => l.status)).toEqual(['completed', 'in_progress', 'not_started']);
    const page = await get(`/api/learn/lessons/${second.lessonId}`);
    expect(page.course.progress).toEqual(expected);
    expect(page.lessons.map((l) => l.status)).toEqual(['completed', 'in_progress', 'not_started']);
    expect(page.lesson).toMatchObject({ completed: false, video: { ready: true, percent: 20, resumeAt: 20, threshold: 90 } });
  });

  test('SOPs say whether they were read; another person\'s progress is never shown', async () => {
    const id = await sop('lesson_version_id', lesson.versionId);
    expect((await get(`/api/learn/lessons/${lesson.lessonId}`)).sops[0].read).toBe(false);
    await q('INSERT INTO material_reads (user_id, stored_name) SELECT ?, stored_name FROM materials WHERE id = ?', [w.leadA.id, id]);
    expect((await get(`/api/learn/lessons/${lesson.lessonId}`)).sops[0].read).toBe(false);
    await read(id);
    expect((await get(`/api/learn/lessons/${lesson.lessonId}`)).sops[0].read).toBe(true);
    expect((await get(`/api/learn/courses/${courseId}`)).sops).toBeUndefined();
  });

  test("one person's watching never shows for a team mate, or changes with theirs (FR-PRG-01, FR-PRG-03)", async () => {
    await video(lesson.versionId, 'as_1', 20);
    expect((await watch([[0, 20]], 12)).body).toEqual({ percent: 100, completed: true });
    const mate = await createUser(t.db, { role: 'learner' });
    await addMember(t.db, w.teamA.id, mate.id);
    const other = await signedIn(t.app, mate.email);
    const rowOf = (userId) => q('SELECT * FROM video_progress WHERE user_id = ?', [userId]);
    const before = await rowOf(w.learner.id);

    const nothing = { completed: 0, total: 1, percent: 0 };
    expect((await other.get('/api/learn/courses')).body.courses[0].progress).toEqual(nothing);
    const course = (await other.get(`/api/learn/courses/${courseId}`)).body;
    expect(course.course.progress).toEqual(nothing);
    expect(course.lessons.map((l) => l.status)).toEqual(['not_started']);
    const page = (await other.get(`/api/learn/lessons/${lesson.lessonId}`)).body;
    expect(page.course.progress).toEqual(nothing);
    expect(page.lessons.map((l) => l.status)).toEqual(['not_started']);
    expect(page.lesson).toMatchObject({ completed: false, video: { percent: 0, resumeAt: 0 } });

    expect((await watch([[0, 5]], 5, lesson, other)).body).toEqual({ percent: 25, completed: false });
    expect(await rowOf(w.learner.id)).toEqual(before);
    expect(await rowOf(mate.id)).toHaveLength(1);
    expect((await get(`/api/learn/lessons/${lesson.lessonId}`)).lesson).toMatchObject({ completed: true, video: { percent: 100, resumeAt: 12 } });
  });

  test('a position at the very end resumes from the start', async () => {
    await video(lesson.versionId);
    await watch([[0, 30]], 100);
    expect((await get(`/api/learn/lessons/${lesson.lessonId}`)).lesson.video.resumeAt).toBe(0);
  });
});

describe('completions met on reading a learner page are kept (FR-PRG-02, G2)', () => {
  const pages = {
    'the course list': () => '/api/learn/courses',
    'the course page': () => `/api/learn/courses/${courseId}`,
    'the lesson page': () => `/api/learn/lessons/${lesson.lessonId}`,   // any lesson of the course
  };
  const readBy = (user, materialId) =>
    q('INSERT INTO material_reads (user_id, stored_name) SELECT ?, stored_name FROM materials WHERE id = ?', [user.id, materialId]);
  const kept = (user) => q('SELECT lesson_id, lesson_version_id FROM lesson_progress WHERE user_id = ?', [user.id]);

  test.each(Object.keys(pages))('a lesson published after its file was read is kept by %s, and survives a new SOP', async (name) => {
    const old = await sop('lesson_version_id', lesson.versionId);
    await read(old);
    // The same stored file in another lesson's version, as a copied draft has it.
    const later = await publishedLesson('Later');
    await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) SELECT ?, type, stored_name, original_name, mime, size, position, status FROM materials WHERE id = ?", [later.versionId, old]);
    expect(await completions(later)).toBe(0);
    expect((await learner.get(pages[name]())).status).toBe(200);
    expect(await completions(later)).toBe(1);

    await q('DELETE FROM materials WHERE id = ?', [old]);
    await sop('lesson_version_id', lesson.versionId);
    const course = (await learner.get(`/api/learn/courses/${courseId}`)).body;
    expect(course.lessons.map((l) => l.status)).toEqual(['completed', 'completed']);
    expect(course.course.progress).toEqual({ completed: 2, total: 2, percent: 100 });
    expect((await learner.get(`/api/learn/lessons/${lesson.lessonId}`)).body.sops[0].read).toBe(false);
  });

  test('nothing is kept for a person who cannot open the course', async () => {
    const id = await sop('lesson_version_id', lesson.versionId);
    await readBy(w.leadB, id);                                       // they meet the conditions, but not the access rule
    expect((await leadB.get('/api/learn/courses')).body.courses).toEqual([]);
    expect((await leadB.get(`/api/learn/courses/${courseId}`)).status).toBe(404);
    expect((await leadB.get(`/api/learn/lessons/${lesson.lessonId}`)).status).toBe(404);
    expect(await q('SELECT * FROM lesson_progress')).toHaveLength(0);
  });

  test('only the signed-in person is recorded, and never a lesson with nothing to do (G6)', async () => {
    await learner.get(`/api/learn/courses/${courseId}`);              // the lesson is empty: shown complete, not kept
    expect(await q('SELECT * FROM lesson_progress')).toHaveLength(0);
    const id = await sop('lesson_version_id', lesson.versionId);
    await readBy(w.leadA, id);
    await readBy(w.learner, id);
    await learner.get(`/api/learn/courses/${courseId}`);
    expect(await kept(w.learner)).toEqual([{ lesson_id: lesson.lessonId, lesson_version_id: lesson.versionId }]);
    expect(await kept(w.leadA)).toHaveLength(0);
  });
});

describe('course progress (FR-PRG-03)', () => {
  test('completed required lessons over required lessons; optional and draft lessons are left out', async () => {
    const second = await publishedLesson('Second');
    const third = await publishedLesson('Third');
    const optional = await publishedLesson('Optional');
    await createLesson(t.db, courseId, 'Draft');
    await q('UPDATE lessons SET is_required = 0 WHERE id = ?', [optional.lessonId]);
    for (const target of [second, third, optional]) await sop('lesson_version_id', target.versionId);
    const result = await states();                                   // only the empty lesson is complete
    expect(result.progress).toEqual({ completed: 1, total: 3, percent: 33 });
    expect(result.lessons.size).toBe(4);
    expect(result.lessons.get(second.lessonId)).toMatchObject({ completed: false, videoPercent: null, sopsRead: 0, sopsTotal: 1 });
  });

  test('a course with no required lesson has no percentage', async () => {
    await q('UPDATE lessons SET is_required = 0 WHERE course_id = ?', [courseId]);
    expect((await states()).progress).toEqual({ completed: 0, total: 0, percent: null });
  });
});
