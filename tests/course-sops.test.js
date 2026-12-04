import { readdir } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { PNG } from './helpers/files.js';

let t, w, admin, leadA, leadB, learner, courseId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM courses');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM rate_limits');
  courseId = await createCourse(t.db, w.teamA.id);
});

const send = (client, id = courseId, name = 'guide.txt', data = Buffer.from('Step one\n'), fields = {}) => {
  const req = client.agent.post(`/api/materials/for-course/${id}`).set('X-CSRF-Token', client.csrf);
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  return req.attach('file', data, { filename: name, contentType: 'application/octet-stream' });
};
const stored = async () => (await readdir(path.join(t.config.uploadDir, 'materials')).catch(() => []));
/** The details of every audit entry for one action on one material. */
const auditOf = async (action, id) => (await t.db.query(
  "SELECT details FROM audit_log WHERE action = ? AND target_type = 'material' AND target_id = ? ORDER BY id", [action, id]))
  .map((row) => (typeof row.details === 'string' ? JSON.parse(row.details) : row.details));

describe('migration 004 (S1)', () => {
  test('can be run again without error', async () => {
    await t.db.query("DELETE FROM schema_migrations WHERE name = '004_course_materials.sql'");
    await expect(migrate(t.db)).resolves.toEqual(['004_course_materials.sql']);
  });

  test('deleting a course removes its SOP rows', async () => {
    expect((await send(leadA)).status).toBe(201);
    await t.db.query('DELETE FROM courses WHERE id = ?', [courseId]);
    const [{ n }] = await t.db.query('SELECT COUNT(*) AS n FROM materials');
    expect(Number(n)).toBe(0);
  });
});

describe('course SOPs (FR-DOC-01, FR-DOC-03, S1)', () => {
  test('a lead uploads an SOP to a course; it is queued for reading, audited and listed on the course', async () => {
    const res = await send(leadA);
    expect(res.status).toBe(201);
    expect(res.body.material).toMatchObject({ courseId, versionId: null, type: 'sop', originalName: 'guide.txt', status: 'processing', position: 1 });
    expect(JSON.stringify(res.body)).not.toMatch(/stored|[a-f0-9]{32}/);
    const [job] = await t.db.query("SELECT payload FROM jobs WHERE type = 'extract_document'");
    expect(JSON.parse(job.payload)).toEqual({ materialId: res.body.material.id });
    const entries = await auditOf('material.upload', res.body.material.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ courseId, type: 'sop' });
    expect((await send(admin)).body.material.position).toBe(2);
    const course = await leadA.get(`/api/courses/${courseId}`);
    expect(course.body.materials.map((m) => m.position)).toEqual([1, 2]);
  });

  test('refused for another team (404), a learner (403) and signed out (401), writing nothing', async () => {
    const before = (await stored()).length;
    expect((await send(leadB)).status).toBe(404);
    expect((await send(learner)).status).toBe(403);
    expect((await request(t.app).post(`/api/materials/for-course/${courseId}`)).status).toBe(401);
    expect((await stored()).length).toBe(before);
  });

  test('wrong type of file is refused, and a course cannot hold screenshots', async () => {
    expect((await send(leadA, courseId, 'run.exe', Buffer.from('MZ'))).status).toBe(400);
    const shot = await send(leadA, courseId, 'a.png', PNG, { type: 'screenshot', caption: 'x', piiConfirmed: 'true' });
    expect(shot.status).toBe(400);
  });

  test('download, retry and delete follow the course permission', async () => {
    const { id } = (await send(leadA)).body.material;
    expect((await leadA.get(`/api/materials/${id}/download`)).status).toBe(200);
    expect((await leadB.get(`/api/materials/${id}/download`)).status).toBe(404);
    await t.db.query("UPDATE materials SET status = 'failed' WHERE id = ?", [id]);
    expect((await leadB.post(`/api/materials/${id}/retry`)).status).toBe(404);
    expect((await leadA.post(`/api/materials/${id}/retry`)).status).toBe(200);
    expect((await leadB.delete(`/api/materials/${id}`)).status).toBe(404);
    const before = (await stored()).length;
    expect((await leadA.delete(`/api/materials/${id}`)).status).toBe(204);
    expect((await stored()).length).toBe(before - 1);
    const entries = await auditOf('material.delete', id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ courseId, versionId: null, type: 'sop' });
  });

  test('only someone who manages the course can change an SOP caption, and the change is audited', async () => {
    const { id } = (await send(leadA)).body.material;
    const url = `/api/materials/${id}`;
    const caption = async () => (await t.db.query('SELECT caption FROM materials WHERE id = ?', [id]))[0].caption;
    expect((await leadB.patch(url, { caption: 'Theirs' })).status).toBe(404);
    expect((await learner.patch(url, { caption: 'Mine' })).status).toBe(403);
    expect((await request(t.app).patch(url).send({ caption: 'Nobody' })).status).toBe(401);
    expect(await caption()).toBe('');
    expect(await auditOf('material.update', id)).toEqual([]);
    const res = await leadA.patch(url, { caption: 'Read this first' });
    expect(res.status).toBe(200);
    expect(res.body.material).toMatchObject({ id, courseId, caption: 'Read this first' });
    expect(await caption()).toBe('Read this first');
    expect(await auditOf('material.update', id)).toEqual([{ field: 'caption' }]);
  });

  test('course SOPs are not copied into a lesson draft', async () => {
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    await send(leadA);
    await t.db.query("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [versionId]);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions`, {})).status).toBe(201);
    const [{ n }] = await t.db.query('SELECT COUNT(*) AS n FROM materials');
    expect(Number(n)).toBe(1);
  });
});

describe('publishing with a course SOP (FR-PUB-02, S4)', () => {
  const problems = async (versionId, lessonId) =>
    (await leadA.get(`/api/lessons/${lessonId}/versions/${versionId}`)).body.version.problems.map((p) => p.code);

  test('a lesson without a video is publishable once the course has an SOP whose text was read', async () => {
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);
    const { id } = (await send(leadA)).body.material;
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);      // still being read
    await t.db.query("UPDATE materials SET status = 'ready' WHERE id = ?", [id]);
    expect(await problems(versionId, lessonId)).toEqual([]);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions/${versionId}/submit`, {})).status).toBe(200);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions/${versionId}/publish`, {})).status).toBe(200);
  });

  test('another course\'s SOP does not count, and the version detail lists only this course\'s SOPs', async () => {
    const otherCourse = await createCourse(t.db, w.teamA.id, 'Other');
    const other = (await send(leadA, otherCourse)).body.material;
    await t.db.query("UPDATE materials SET status = 'ready' WHERE id = ?", [other.id]);
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);
    const mine = (await send(leadA)).body.material;
    const detail = (await leadA.get(`/api/lessons/${lessonId}/versions/${versionId}`)).body.version;
    expect(detail.courseMaterials.map((m) => m.id)).toEqual([mine.id]);
    expect(detail.materials).toEqual([]);
  });
});
