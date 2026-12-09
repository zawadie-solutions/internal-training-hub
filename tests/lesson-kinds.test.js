import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, seedWorld } from './helpers/content.js';
import { makeDocx, makePdf, PNG } from './helpers/files.js';
import { race } from './helpers/race.js';

let t, w, admin, lead, leadB, learner, courseA;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id);
  [admin, lead, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM rate_limits');
  t.video.calls.length = 0;
});

const q = (sql, params) => t.db.query(sql, params);
const make = async (kind) => {
  const res = await lead.post(`/api/courses/${courseA}/lessons`, { title: 'Lesson', ...(kind ? { kind } : {}) });
  return { res, lessonId: res.body.lesson?.id, versionId: res.body.lesson?.versions[0].id };
};
const post = (client, versionId, type, file, extra = {}) => {
  const req = client.agent.post(`/api/materials/for-version/${versionId}`).set('X-CSRF-Token', client.csrf).field('type', type);
  for (const [k, v] of Object.entries(extra)) req.field(k, v);
  return req.attach('file', file.data, { filename: file.name });
};
const sop = (client, versionId, name = 'guide.txt', data = Buffer.from('Step one\n')) => post(client, versionId, 'sop', { name, data });
const shot = (client, versionId) => post(client, versionId, 'screenshot', { name: 's.png', data: PNG }, { caption: 'The screen', piiConfirmed: 'true' });
const problems = async (versionId) => (await lead.get(`/api/lessons/${(await q('SELECT lesson_id FROM lesson_versions WHERE id = ?', [versionId]))[0].lesson_id}/versions/${versionId}`)).body.version.problems;
const codes = async (versionId) => (await problems(versionId)).map((p) => p.code);
const addVideoRow = (versionId) => q("INSERT INTO videos (lesson_version_id, status) VALUES (?, 'uploading')", [versionId]);
const addDoc = (versionId, status = 'ready') => q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'a.txt', 'text/plain', 1, 1, ?)", [versionId, `${'a'.repeat(31)}${Math.floor(Math.random() * 10)}.txt`, status]);

describe('R1: a lesson is a video or an SOP lesson (FR-DOC-01)', () => {
  test('the kind is chosen when the lesson is made; the default is video; an unknown kind is 400', async () => {
    expect((await make('sop')).res.body.lesson.kind).toBe('sop');
    expect((await make()).res.body.lesson.kind).toBe('video');
    expect((await make('video')).res.body.lesson.kind).toBe('video');
    const bad = await make('audio');
    expect(bad.res.status).toBe(400);
    expect(await q('SELECT 1 FROM lessons')).toHaveLength(3);
  });

  test('the kind is returned by the course, lesson and version reads', async () => {
    const { lessonId, versionId } = await make('sop');
    expect((await lead.get(`/api/lessons/${lessonId}`)).body.lesson.kind).toBe('sop');
    expect((await lead.get(`/api/courses/${courseA}`)).body.lessons[0].kind).toBe('sop');
    expect((await lead.get(`/api/lessons/${lessonId}/versions/${versionId}`)).body.version.kind).toBe('sop');
  });
});

describe('R2: SOP documents', () => {
  test.each(['guide.pdf', 'guide.txt', 'guide.md'])('an SOP lesson draft takes %s', async (name) => {
    const { versionId } = await make('sop');
    const data = name.endsWith('.pdf') ? makePdf('Step one') : Buffer.from('# Steps\nStep one\n');
    expect((await sop(lead, versionId, name, data)).status).toBe(201);
  });

  test('a second document answers 409, and a Word file 400 naming the allowed types', async () => {
    const { versionId } = await make('sop');
    expect((await sop(lead, versionId)).status).toBe(201);
    const second = await sop(lead, versionId, 'two.txt');
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('This lesson already has a document. Delete it first.');
    expect(await q("SELECT 1 FROM materials WHERE type = 'sop'")).toHaveLength(1);
    const other = await make('sop');
    const word = await sop(lead, other.versionId, 'guide.docx', await makeDocx(['Step one']));
    expect(word.status).toBe(400);
    expect(word.body.error).toMatch(/PDF, TXT or MD/);
    expect(await q("SELECT 1 FROM materials WHERE lesson_version_id = ?", [other.versionId])).toHaveLength(0);
  });

  test('a video lesson refuses an SOP, and both kinds accept a screenshot', async () => {
    const video = await make('video');
    const res = await sop(lead, video.versionId);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('SOP documents go in an SOP lesson.');
    expect((await shot(lead, video.versionId)).status).toBe(201);
    const doc = await make('sop');
    expect((await shot(lead, doc.versionId)).status).toBe(201);
  });
});

describe('videos are for video lessons', () => {
  test('an SOP lesson refuses a video before Mux is called', async () => {
    const { versionId } = await make('sop');
    const res = await lead.post('/api/videos', { versionId });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This is an SOP lesson. Videos go in a video lesson.');
    expect(t.video.callsTo('createUpload')).toHaveLength(0);
    expect(await q('SELECT 1 FROM videos')).toHaveLength(0);
  });

  test('a video lesson still gets its upload', async () => {
    const { versionId } = await make('video');
    expect((await lead.post('/api/videos', { versionId })).status).toBe(201);
  });
});

describe('R5, FR-PUB-02: what blocks publishing', () => {
  test('an SOP lesson needs a document that has been checked', async () => {
    const { versionId } = await make('sop');
    expect(await codes(versionId)).toEqual(['no_document']);
    await addDoc(versionId, 'processing');
    expect(await codes(versionId)).toEqual(['document_not_ready']);
    await q("UPDATE materials SET status = 'failed'");
    expect(await codes(versionId)).toEqual(['document_failed']);
    await q("UPDATE materials SET status = 'ready'");
    expect(await codes(versionId)).toEqual([]);
    await q("UPDATE materials SET status = 'no_text'");
    expect(await codes(versionId)).toEqual([]);
  });

  test('a video lesson needs a video, even with screenshots', async () => {
    const { versionId } = await make('video');
    await shot(lead, versionId);
    const list = await problems(versionId);
    expect(list).toEqual([{ code: 'no_content', message: 'Add a video.' }]);
  });

  test('the title rule applies to both kinds', async () => {
    const { versionId } = await make('sop');
    await q("UPDATE lesson_versions SET title = ' ' WHERE id = ?", [versionId]);
    expect(await codes(versionId)).toEqual(['title', 'no_document']);
  });

  test('an SOP lesson with a ready document publishes, and a new draft copies the document and keeps the kind', async () => {
    const { lessonId, versionId } = await make('sop');
    await addDoc(versionId);
    expect((await lead.post(`/api/lessons/${lessonId}/versions/${versionId}/submit`, {})).status).toBe(200);
    expect((await admin.post(`/api/lessons/${lessonId}/versions/${versionId}/publish`, {})).status).toBe(200);
    const draft = await lead.post(`/api/lessons/${lessonId}/versions`, {});
    expect(draft.status).toBe(201);
    expect(draft.body.version).toMatchObject({ kind: 'sop' });
    expect(draft.body.version.materials.filter((m) => m.type === 'sop')).toHaveLength(1);
    expect((await q('SELECT kind FROM lessons WHERE id = ?', [lessonId]))[0].kind).toBe('sop');
  });
});

describe('R4: changing the kind', () => {
  const patch = (client, lessonId, body) => client.patch(`/api/lessons/${lessonId}`, body);

  test('works on a lesson with one empty draft', async () => {
    const { lessonId } = await make('video');
    const res = await patch(lead, lessonId, { kind: 'sop' });
    expect(res.status).toBe(200);
    expect(res.body.lesson.kind).toBe('sop');
    expect((await q("SELECT details FROM audit_log WHERE action = 'lesson.update'")).map((r) => JSON.parse(r.details))).toContainEqual({ kind: 'sop' });
  });

  test('isRequired still works, and a body with neither field is 400', async () => {
    const { lessonId } = await make('video');
    expect((await patch(lead, lessonId, { isRequired: false })).body.lesson.isRequired).toBe(false);
    expect((await patch(lead, lessonId, {})).status).toBe(400);
    expect((await patch(lead, lessonId, { kind: 'audio' })).status).toBe(400);
    expect((await patch(lead, lessonId, { isRequired: 'no' })).status).toBe(400);
  });

  test('is refused once there is a video, a document or a second version', async () => {
    const message = 'The type can only be changed while the lesson is a single draft with no video or document.';
    const a = await make('video');
    await addVideoRow(a.versionId);
    const withVideo = await patch(lead, a.lessonId, { kind: 'sop' });
    expect(withVideo.status).toBe(409);
    expect(withVideo.body.error).toBe(message);
    const b = await make('sop');
    await addDoc(b.versionId);
    expect((await patch(lead, b.lessonId, { kind: 'video' })).status).toBe(409);
    const c = await make('video');
    await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'Two')", [c.lessonId]);
    expect((await patch(lead, c.lessonId, { kind: 'sop' })).status).toBe(409);
    const d = await make('video');
    await q("UPDATE lesson_versions SET status = 'in_review' WHERE id = ?", [d.versionId]);
    expect((await patch(lead, d.lessonId, { kind: 'sop' })).status).toBe(409);
    expect((await q('SELECT kind FROM lessons ORDER BY id')).map((r) => r.kind)).toEqual(['video', 'sop', 'video', 'video']);
  });

  test('another team lead gets 404, a learner 403', async () => {
    const { lessonId } = await make('video');
    expect((await patch(leadB, lessonId, { kind: 'sop' })).status).toBe(404);
    expect((await patch(learner, lessonId, { kind: 'sop' })).status).toBe(403);
    expect((await q('SELECT kind FROM lessons WHERE id = ?', [lessonId]))[0].kind).toBe('video');
  });
});

describe('an SOP upload and a change of kind at the same time', () => {
  test.each([['upload first', true], ['change first', false]])('never leave a video lesson holding a document (%s)', async (_name, uploadFirst) => {
    const { lessonId, versionId } = await make('sop');
    const upload = () => sop(lead, versionId);
    const change = () => lead.patch(`/api/lessons/${lessonId}`, { kind: 'video' });
    const answers = await race(t.dbConfig, [['SELECT id FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]]], uploadFirst ? [upload, change] : [change, upload], { inOrder: true });
    const [uploaded, changed] = uploadFirst ? answers : [answers[1], answers[0]];
    expect([uploaded.status, changed.status]).toEqual(uploadFirst ? [201, 409] : [409, 200]);
    const [{ kind }] = await q('SELECT kind FROM lessons WHERE id = ?', [lessonId]);
    const docs = await q("SELECT 1 FROM materials WHERE lesson_version_id = ? AND type = 'sop'", [versionId]);
    expect(kind === 'video' && docs.length > 0).toBe(false);
  });
});
