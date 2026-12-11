import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { materialsDir } from '../server/storage.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadA, leadB, learner, outsider, teamless, courseId, published, draftOnly;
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
/** A published SOP lesson in the course, holding one document. */
async function sopLesson(name = 'guide.txt') {
  const lesson = await createLesson(t.db, courseId, 'Read the guide', 'sop');
  await publish(lesson);
  return { ...lesson, materialId: await material('lesson_version_id', lesson.versionId, { name }) };
}
const video = (versionId, name) =>
  q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', 60)", [versionId, `as_${name}`, name]);

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const other = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, other.id, false);
  const nobody = await createUser(t.db, { role: 'learner' });
  [admin, leadA, leadB, learner, outsider, teamless] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner, other, nobody].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await q('DELETE FROM courses');
  courseId = await createCourse(t.db, w.teamA.id, 'Pre-Setup basics');
  published = await createLesson(t.db, courseId, 'Published lesson');
  await publish(published);
  draftOnly = await createLesson(t.db, courseId, 'Secret draft lesson');
  t.video.calls.length = 0;
});

const url = {
  courses: '/api/learn/courses',
  course: (id = courseId) => `/api/learn/courses/${id}`,
  lesson: (id = published.lessonId) => `/api/learn/lessons/${id}`,
  playback: (id = published.lessonId) => `/api/learn/lessons/${id}/playback`,
  file: (id) => `/api/learn/materials/${id}/download`,       // screenshots only
  view: (id) => `/api/learn/materials/${id}/view`,           // SOPs, through the reader
};
/** An SOP as the on-screen reader asks for it (FR-DOC-01). */
const view = (client, id) => client.get(url.view(id)).set('X-ITH-Reader', '1');

describe('transcript for learners (FR-LRN-01)', () => {
  const transcript = (id = published.lessonId) => `/api/learn/lessons/${id}/transcript`;
  const addTranscript = async (versionId, name, lines) => {
    const { insertId } = await video(versionId, name);
    for (const [i, text] of lines.entries()) {
      await q('INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)', [insertId, i + 1, i * 4000, i * 4000 + 3000, text]);
    }
  };

  test('a team member reads the published transcript in order, with start times only', async () => {
    await addTranscript(published.versionId, 'pb_t', ['Open the file.', 'Check the name.']);
    const res = await learner.get(transcript());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ segments: [{ startMs: 0, text: 'Open the file.' }, { startMs: 4000, text: 'Check the name.' }] });
  });

  test('never the draft transcript, and nothing for a draft-only lesson', async () => {
    await addTranscript(published.versionId, 'pb_t', ['Published words.']);
    await addTranscript(draftOnly.versionId, 'pb_d', ['Unpublished words.']);
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    await q("UPDATE transcript_segments s JOIN videos v ON v.id = s.video_id SET s.text = 'Draft correction.' WHERE v.lesson_version_id = ?", [draft]);
    const res = await learner.get(transcript());
    expect(res.body.segments.map((s) => s.text)).toEqual(['Published words.']);
    expect((await learner.get(transcript(draftOnly.lessonId))).status).toBe(404);
  });

  test('other teams and people without a team get 404, signed out 401', async () => {
    await addTranscript(published.versionId, 'pb_t', ['Open the file.']);
    for (const client of [leadB, outsider, teamless]) expect((await client.get(transcript())).status).toBe(404);
    expect((await request(t.app).get(transcript())).status).toBe(401);
  });

  test('a lesson without a transcript answers an empty list', async () => {
    expect((await learner.get(transcript())).body).toEqual({ segments: [] });
  });
});

describe('who can open a course (S5)', () => {
  test('a member sees the team\'s published courses with published lessons only', async () => {
    const list = await learner.get(url.courses);
    expect(list.status).toBe(200);
    // A lesson with neither video nor SOP counts as complete (G6).
    expect(list.body.courses).toEqual([expect.objectContaining({ id: courseId, title: 'Pre-Setup basics', teamId: w.teamA.id, lessonCount: 1, progress: { completed: 1, total: 1, percent: 100 }, dueDate: null, overdue: false })]);
    const course = await learner.get(url.course());
    expect(course.body.lessons).toEqual([{ id: published.lessonId, kind: 'video', title: 'Published lesson', isRequired: true, status: 'completed', durationSeconds: null }]);
    expect(course.text).not.toContain('Secret draft');
  });

  test('the team lead and an admin can open it too; people on other teams cannot', async () => {
    await video(published.versionId, 'pb_a');
    for (const client of [leadA, admin]) expect((await client.get(url.course())).status).toBe(200);
    for (const client of [leadB, outsider, teamless]) {
      expect((await client.get(url.courses)).body.courses).toEqual([]);
      expect((await client.get(url.course())).status).toBe(404);
      expect((await client.get(url.lesson())).status).toBe(404);
      expect((await client.get(url.playback())).status).toBe(404);
    }
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });

  test('each person is sent only their own team\'s courses; an admin is sent all of them', async () => {
    const theirs = await createCourse(t.db, w.teamB.id, 'Team B only');
    await publish(await createLesson(t.db, theirs, 'B lesson'));
    const mine = await learner.get(url.courses);
    expect(mine.body.courses.map((c) => c.id)).toEqual([courseId]);
    expect(mine.text).not.toMatch(/Team B only/);
    expect(mine.text).not.toContain(w.teamB.name);
    expect((await outsider.get(url.courses)).body.courses.map((c) => c.id)).toEqual([theirs]);
    expect((await learner.get(url.course(theirs))).status).toBe(404);
    expect((await admin.get(url.courses)).body.courses.map((c) => c.id).sort()).toEqual([courseId, theirs].sort());
  });

  test('signed-out visitors get 401 everywhere', async () => {
    const { materialId: sop } = await sopLesson();
    for (const path_ of [url.courses, url.course(), url.lesson(), url.playback(), url.file(sop), url.view(sop)]) {
      expect((await request(t.app).get(path_)).status).toBe(401);
    }
  });

  test('a course with nothing published, and an archived course, are not there', async () => {
    const empty = await createCourse(t.db, w.teamA.id, 'Nothing yet');
    await createLesson(t.db, empty);
    expect((await learner.get(url.courses)).body.courses.map((c) => c.id)).toEqual([courseId]);
    expect((await learner.get(url.course(empty))).status).toBe(404);
    const { materialId: sop } = await sopLesson();
    await video(published.versionId, 'pb_archived');
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseId]);
    for (const client of [learner, admin]) {
      expect((await client.get(url.courses)).body.courses).toEqual([]);
      for (const gone of [url.course(), url.lesson(), url.playback()]) expect((await client.get(gone)).status).toBe(404);
      expect((await view(client, sop)).status).toBe(404);
    }
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });

  test('a published pointer to a version that is not published opens nothing', async () => {
    const { materialId: file, versionId, lessonId } = await sopLesson();
    expect((await view(learner, file)).status).toBe(200);
    await q("UPDATE lesson_versions SET status = 'draft' WHERE id = ?", [versionId]);
    // A second published lesson keeps the course open, so only the file rule can refuse it.
    expect((await learner.get(url.course())).status).toBe(200);
    expect((await view(learner, file)).status).toBe(404);
    expect((await learner.get(url.lesson(lessonId))).status).toBe(404);
    await q("UPDATE lesson_versions SET status = 'draft' WHERE id = ?", [published.versionId]);
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = NULL WHERE course_id = ?', [courseId]);
    expect((await learner.get(url.courses)).body.courses).toEqual([]);
    expect((await learner.get(url.course())).status).toBe(404);
    expect((await learner.get(url.lesson())).status).toBe(404);
  });

  test('a version marked published that its lesson no longer points to is refused', async () => {
    const { materialId: file, versionId, lessonId } = await sopLesson();
    expect((await view(learner, file)).status).toBe(200);
    const next = await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, 2, 'Newer', 'published')", [lessonId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [next.insertId, lessonId]);
    expect((await q('SELECT status FROM lesson_versions WHERE id = ?', [versionId]))[0].status).toBe('published');
    expect((await learner.get(url.course())).status).toBe(200);
    expect((await view(learner, file)).status).toBe(404);
  });

  test('leaving the team removes access on the next request', async () => {
    const person = await createUser(t.db);
    await addMember(t.db, w.teamA.id, person.id);
    const client = await signedIn(t.app, person.email);
    expect((await client.get(url.course())).status).toBe(200);
    await q('DELETE FROM team_members WHERE user_id = ?', [person.id]);
    expect((await client.get(url.course())).status).toBe(404);
  });

  test('ids that are not numbers are 404', async () => {
    expect((await learner.get('/api/learn/courses/abc')).status).toBe(404);
    expect((await learner.get('/api/learn/lessons/1e1')).status).toBe(404);
    expect((await learner.get('/api/learn/lessons/1e1/playback')).status).toBe(404);
    expect((await learner.get('/api/learn/materials/abc/download')).status).toBe(404);
    expect((await view(learner, 'abc')).status).toBe(404);
  });
});

describe('the lesson (FR-LRN-01, FR-PUB-01)', () => {
  test('each listed lesson has its video length once the video is ready, null otherwise (D5)', async () => {
    const second = await createLesson(t.db, courseId, 'Second lesson');
    await publish(second);
    const third = await createLesson(t.db, courseId, 'Third lesson');
    await publish(third);
    await video(published.versionId, 'pb_d');
    await q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, 'as_wait', NULL, 'processing', 90)", [second.versionId]);
    const { lessonId: sopId } = await sopLesson('d.txt');
    const durations = (body) => body.lessons.map((l) => [l.id, l.durationSeconds]);
    const expected = [[published.lessonId, 60], [second.lessonId, null], [third.lessonId, null], [sopId, null]];
    expect(durations((await learner.get(url.lesson())).body)).toEqual(expected);
    expect(durations((await learner.get(url.course())).body)).toEqual(expected);
  });

  test('shows the published version with its kind, screenshots and own documents, never the draft', async () => {
    const lessonSop = await material('lesson_version_id', published.versionId, { name: 'old.txt' });
    const shot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    await q("UPDATE lesson_versions SET title = 'Unpublished rewrite' WHERE id = ?", [draft]);
    const res = await learner.get(url.lesson());
    expect(res.body.lesson).toEqual({ id: published.lessonId, title: 'Published lesson', summary: '', kind: 'video', video: null, completed: false, hasQuiz: false });
    expect(res.body.sops.map((m) => m.id)).toEqual([lessonSop]);
    expect(res.body.screenshots.map((m) => m.id)).toEqual([shot]);
    expect(res.body.lessons.map((l) => l.id)).toEqual([published.lessonId]);
    expect(res.text).not.toMatch(/Unpublished rewrite|Secret draft|stored|[a-f0-9]{32}/);
    expect((await learner.get(url.lesson(draftOnly.lessonId))).status).toBe(404);
  });

  test('sends learners only what the screens use about a file, never the details a lead manages', async () => {
    const { lessonId, materialId: docId } = await sopLesson('doc.txt');
    const shot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    await q("UPDATE materials SET status = 'failed', extract_error = 'internal detail' WHERE id = ?", [docId]);
    const keys = ['caption', 'id', 'mime', 'originalName', 'size', 'type'];
    const course = (await learner.get(url.course())).body;
    const sopPage = (await learner.get(url.lesson(lessonId))).body;
    const videoPage = (await learner.get(url.lesson())).body;
    expect(course.sops).toBeUndefined();
    expect(course.lessons.map((l) => [l.id, l.kind])).toEqual([[published.lessonId, 'video'], [lessonId, 'sop']]);
    expect(sopPage.lesson.kind).toBe('sop');
    expect(sopPage.sops.map((m) => m.id)).toEqual([docId]);
    expect(videoPage.screenshots.map((m) => m.id)).toEqual([shot]);
    for (const file of sopPage.sops) expect(Object.keys(file).sort()).toEqual([...keys, 'read'].sort());
    for (const file of videoPage.screenshots) expect(Object.keys(file).sort()).toEqual(keys);
    expect(sopPage.sops[0]).toEqual({ id: docId, type: 'sop', originalName: 'doc.txt', mime: 'text/plain', size: 7, caption: 'cap', read: false });
  });

  test('files of published versions only, and only for people who can open the course', async () => {
    const { materialId: courseSop } = await sopLesson();
    const publishedShot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    const draftFile = await material('lesson_version_id', draftOnly.versionId);
    const draftShot = await material('lesson_version_id', draftOnly.versionId, { type: 'screenshot', name: 'd.png', ext: 'png' });
    const ok = await view(learner, courseSop);
    expect(ok.status).toBe(200);
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['content-security-policy']).toContain('sandbox');
    expect(ok.headers['content-disposition']).toBe('inline');
    expect((await learner.get(url.file(courseSop))).status).toBe(404);   // an SOP is never a download (FR-DOC-01)
    expect((await learner.get(url.file(publishedShot))).status).toBe(200);
    expect((await admin.get(url.file(publishedShot))).status).toBe(200);
    expect((await view(learner, draftFile)).status).toBe(404);
    expect((await learner.get(url.file(draftShot))).status).toBe(404);
    for (const client of [leadB, outsider, teamless]) {
      expect((await view(client, courseSop)).status).toBe(404);
      expect((await client.get(url.file(publishedShot))).status).toBe(404);
    }
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [published.versionId]);
    await q('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [published.lessonId]);
    expect((await learner.get(url.file(publishedShot))).status).toBe(404);
    await q('UPDATE lessons SET published_version_id = NULL WHERE course_id = ?', [courseId]);
    expect((await view(learner, courseSop)).status).toBe(404);   // the course has nothing published now
  });

  test('a draft copy and a replaced version keep their files to themselves', async () => {
    const oldShot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    const [copy] = await q('SELECT id FROM materials WHERE lesson_version_id = ?', [draft]);
    expect((await learner.get(url.file(copy.id))).status).toBe(404);       // same stored file, unpublished row
    expect((await learner.get(url.file(oldShot))).status).toBe(200);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [published.versionId]);
    await publish({ lessonId: published.lessonId, versionId: draft });
    expect((await learner.get(url.file(oldShot))).status).toBe(404);
    expect((await learner.get(url.file(copy.id))).status).toBe(200);
  });

  test('a row that claims both a course and a version is not served or listed, published or not', async () => {
    const stray = await material('lesson_version_id', draftOnly.versionId);
    const strayPublished = await material('lesson_version_id', published.versionId);
    await q('UPDATE materials SET course_id = ? WHERE id IN (?, ?)', [courseId, stray, strayPublished]);
    expect((await view(learner, stray)).status).toBe(404);
    expect((await view(learner, strayPublished)).status).toBe(404);
    expect((await learner.get(url.lesson())).body.sops).toEqual([]);
    expect((await learner.get(url.course())).body.sops).toBeUndefined();
  });

  test('a material with a course and no version is not downloadable by a learner', async () => {
    const orphan = await material('course_id', courseId);
    expect((await view(learner, orphan)).status).toBe(404);
    expect((await view(admin, orphan)).status).toBe(404);
  });

  test('the management endpoints stay closed to learners', async () => {
    const { materialId: sop } = await sopLesson();
    expect((await learner.get(`/api/courses/${courseId}`)).status).toBe(403);
    expect((await learner.get(`/api/materials/${sop}/download`)).status).toBe(403);
    expect((await learner.get(`/api/lessons/${published.lessonId}/playback`)).status).toBe(403);
  });
});

describe('playback (spec section 8)', () => {
  test('signs the published video only, whatever the query asks for', async () => {
    await video(published.versionId, 'pb_live');
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    await q("UPDATE videos SET mux_playback_id = 'pb_draft' WHERE lesson_version_id = ?", [draft]);
    expect((await learner.get(url.lesson())).body.lesson.video).toEqual({ ready: true, percent: 0, resumeAt: 0, threshold: 90 });
    const res = await learner.get(`${url.playback()}?versionId=${draft}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ versionId: published.versionId, playbackId: 'pb_live' });
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(t.video.callsTo('signPlayback')).toHaveLength(1);
  });

  test('a lesson that was never published is 404 even with a ready video', async () => {
    await video(draftOnly.versionId, 'pb_secret');
    for (const client of [learner, leadA, admin]) expect((await client.get(url.playback(draftOnly.lessonId))).status).toBe(404);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });

  test('no video is 409, and nothing is signed', async () => {
    expect((await learner.get(url.playback())).status).toBe(409);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });

  test('without Mux a member gets 503 and anyone else still gets 404', async () => {
    t.video.available = false;
    try {
      expect((await learner.get(url.playback())).status).toBe(503);
      expect((await outsider.get(url.playback())).status).toBe(404);
    } finally {
      t.video.available = true;
    }
  });

  test('a signing failure is 502 and neither the playback ID nor a token is logged', async () => {
    await video(published.versionId, 'pb_logged');
    const spies = ['log', 'error', 'warn', 'info'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    t.video.failNext('signPlayback', Object.assign(new Error('signing failed for pb_logged v-pb_logged'), { status: 500 }));
    const res = await learner.get(url.playback());
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    spies.forEach((s) => s.mockRestore());
    expect(res.status).toBe(502);
    expect(res.text).not.toContain('pb_logged');
    expect(logged).not.toContain('pb_logged');
  });
});
