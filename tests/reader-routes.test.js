import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { materialsDir } from '../server/storage.js';
import { createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

// FR-DOC-01, R2: learners get an SOP only through the on-screen reader, never as a download.
let t, w, admin, leadA, leadB, learner, teamless, courseId, reading, sop, shot;
const q = (sql, params) => t.db.query(sql, params);
const BYTES = 'Step 1. Open the file.\nStep 2. Check the name.\n';
let files = 0;

async function material(versionId, { type = 'sop', ext = 'txt', name = 'Guide (final).txt' } = {}) {
  files += 1;
  const stored = `${files.toString(16).padStart(32, '0')}.${ext}`;
  await writeFile(path.join(await materialsDir(t.config.uploadDir), stored), BYTES);
  const result = await q(
    `INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, caption, position, status)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, 'ready')`,
    [versionId, type, stored, name, ext === 'png' ? 'image/png' : 'text/plain', Buffer.byteLength(BYTES), files]);
  return result.insertId;
}
async function publish({ lessonId, versionId }) {
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}

const viewUrl = (id) => `/api/learn/materials/${id}/view`;
const downloadUrl = (id) => `/api/learn/materials/${id}/download`;
/** What the reader sends: the address with its header. */
const view = (client, id) => client.get(viewUrl(id)).set('X-ITH-Reader', '1');

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const nobody = await createUser(t.db, { role: 'learner' });
  [admin, leadA, leadB, learner, teamless] = await Promise.all(
    [w.admin, w.leadA, w.leadB, w.learner, nobody].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await q('DELETE FROM courses');
  courseId = await createCourse(t.db, w.teamA.id, 'Pre-Setup basics');
  reading = await createLesson(t.db, courseId, 'Read the guide', 'sop');
  sop = await material(reading.versionId);
  shot = await material(reading.versionId, { type: 'screenshot', ext: 'png', name: 'screen.png' });
  await publish(reading);
});

describe('the reader address (FR-DOC-01)', () => {
  test('a member gets the bytes inline, with no file name and no caching', async () => {
    const res = await view(learner, sop);
    expect(res.status).toBe(200);
    expect(res.text).toBe(BYTES);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['content-disposition']).not.toMatch(/filename/i);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });

  test('without the reader header it is not there, so opening the address in a tab gives nothing', async () => {
    expect((await learner.get(viewUrl(sop))).status).toBe(404);
    expect((await learner.get(viewUrl(sop)).set('X-ITH-Reader', 'yes')).status).toBe(404);
    expect((await admin.get(viewUrl(sop))).status).toBe(404);
  });

  test('an admin and the lead of the course\'s team read it too, with the header', async () => {
    for (const client of [admin, leadA]) {
      const res = await view(client, sop);
      expect(res.status).toBe(200);
      expect(res.text).toBe(BYTES);
      expect(res.headers['content-disposition']).toBe('inline');
    }
  });

  test('a person who cannot open the course gets 404, even with the header', async () => {
    for (const client of [leadB, teamless]) expect((await view(client, sop)).status).toBe(404);
  });

  test('signed out is 401', async () => {
    expect((await request(t.app).get(viewUrl(sop)).set('X-ITH-Reader', '1')).status).toBe(401);
    expect((await request(t.app).get(downloadUrl(shot))).status).toBe(401);
  });

  test('an unpublished version is 404', async () => {
    const draft = await createLesson(t.db, courseId, 'Draft guide', 'sop');
    const draftSop = await material(draft.versionId);
    expect((await view(learner, draftSop)).status).toBe(404);
    expect((await view(admin, draftSop)).status).toBe(404);
  });

  test('a screenshot is not served by the reader address', async () => {
    expect((await view(learner, shot)).status).toBe(404);
  });

  test('ids that are not numbers are 404', async () => {
    expect((await view(learner, 'abc')).status).toBe(404);
  });
});

describe('the download address serves screenshots only', () => {
  test('an SOP is 404 to every role, with or without the header', async () => {
    for (const client of [learner, leadA, admin]) {
      expect((await client.get(downloadUrl(sop))).status).toBe(404);
      expect((await client.get(downloadUrl(sop)).set('X-ITH-Reader', '1')).status).toBe(404);
    }
  });

  test('a screenshot still downloads inline, with its name', async () => {
    const res = await learner.get(downloadUrl(shot));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['content-disposition']).toMatch(/^inline; filename\*=UTF-8''screen\.png$/);
    expect((await leadB.get(downloadUrl(shot))).status).toBe(404);
  });

  test('the lead still downloads the SOP as an attachment from the management address', async () => {
    const res = await leadA.get(`/api/materials/${sop}/download`);
    expect(res.status).toBe(200);
    expect(res.text).toBe(BYTES);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''Guide%20\(final\)\.txt$/);
    expect((await admin.get(`/api/materials/${sop}/download`)).status).toBe(200);
    expect((await learner.get(`/api/materials/${sop}/download`)).status).toBe(403);
  });
});
