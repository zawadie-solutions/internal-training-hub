import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import JSZip from 'jszip';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { JPEG, makeDocx, makePdf, PNG, WEBP } from './helpers/files.js';

let t, w, leadA, leadB, learner, admin, versionA;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  ({ versionId: versionA } = await createLesson(t.db, await createCourse(t.db, w.teamA.id), 'Verify the file', 'sop'));
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
afterEach(() => { vi.restoreAllMocks(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM materials');
  await t.db.query('DELETE FROM jobs');
  await t.db.query("UPDATE lesson_versions SET status = 'draft'");
  await t.db.query('DELETE FROM rate_limits');
});

const upload = (client, versionId, fields, file) => {
  const req = client.agent.post(`/api/materials/for-version/${versionId}`).set('X-CSRF-Token', client.csrf);
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  if (file) req.attach('file', file.data, { filename: file.name, contentType: file.type ?? 'application/octet-stream' });
  return req;
};
const sop = (name, data, type) => ({ name, data, type });
const filesIn = async (sub) => (await readdir(path.join(t.config.uploadDir, sub)).catch(() => []));

describe('FR-DOC-01: SOP upload', () => {
  test.each([
    ['guide.pdf', () => makePdf('Step one'), 'application/pdf'],
    ['guide.txt', () => Buffer.from('Step one\n'), 'text/plain'],
    ['guide.md', () => Buffer.from('# Steps\nStep one\n'), 'text/markdown'],
  ])('accepts %s, stores it under a random name and queues text extraction', async (name, make, mime) => {
    const res = await upload(leadA, versionA, { type: 'sop' }, sop(name, await make()));
    expect(res.status).toBe(201);
    expect(res.body.material).toMatchObject({ versionId: versionA, type: 'sop', originalName: name, mime, status: 'processing', caption: '', position: 1 });
    expect(JSON.stringify(res.body)).not.toMatch(/stored|[a-f0-9]{32}/);
    const [row] = await t.db.query('SELECT stored_name, uploaded_by, pii_confirmed_at FROM materials WHERE id = ?', [res.body.material.id]);
    expect(row.stored_name).toMatch(/^[a-f0-9]{32}\.(pdf|docx|txt|md)$/);
    expect(row.stored_name).not.toContain('guide');
    expect(row.uploaded_by).toBe(w.leadA.id);
    expect(await filesIn('materials')).toContain(row.stored_name);
    const jobs = await t.db.query("SELECT payload FROM jobs WHERE type = 'extract_document'");
    expect(jobs.map((j) => JSON.parse(j.payload))).toEqual([{ materialId: res.body.material.id }]);
  });

  test('refuses a wrong type, a type that does not match its content, and binary data named .txt', async () => {
    const bad = [
      ['page.html', Buffer.from('<script>alert(1)</script>')],
      ['image.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
      ['archive.zip', Buffer.from('PK\u0003\u0004rest')],
      ['tool.exe', Buffer.from('MZ\u0090\u0000\u0003')],
      ['fake.pdf', PNG],                                           // a PNG named .pdf
      ['fake.docx', Buffer.from('not a zip at all')],
      ['binary.txt', Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00])],
      ['noextension', Buffer.from('text')],
    ];
    bad.push(
      ['latin1.txt', Buffer.alloc(9000, 0xe9)],                                   // I3: more than 8 KB that is not UTF-8
      ['blob.txt', Buffer.alloc(9000, 0xff)],                                     // I3: more than 8 KB of binary with no NUL
      ['trailingdot.txt.', Buffer.from('text')],                                  // M10: a trailing dot is no extension
      ['guide.docx', await makeDocx(['Step one'])],                                // R2: Word files are refused, even real ones
      ['renamed.docx', await new JSZip().file('a.txt', 'hello').generateAsync({ type: 'nodebuffer' })], // M10: a ZIP that is not a Word document
    );
    const filesBefore = await filesIn('materials');
    for (const [name, data] of bad) {
      const res = await upload(leadA, versionA, { type: 'sop' }, sop(name, data));
      expect(res.status, name).toBe(400);
    }
    expect(await t.db.query('SELECT 1 FROM materials')).toHaveLength(0);
    expect(await filesIn('materials')).toEqual(filesBefore);
    expect(await filesIn('tmp')).toEqual([]);
  });

  test('I3: text of more than 8 KB is accepted when the 8192nd byte cuts a multi-byte character', async () => {
    for (const text of ['a'.repeat(8191) + 'é'.repeat(100), 'a'.repeat(8190) + '😀'.repeat(50)]) {
      await t.db.query('DELETE FROM materials');                                   // an SOP lesson holds one document
      const res = await upload(leadA, versionA, { type: 'sop' }, sop('long.txt', Buffer.from(text)));
      expect(res.status).toBe(201);
    }
    expect(await filesIn('tmp')).toEqual([]);
  });

  test('refuses an SOP over 20 MB with 413 and leaves nothing behind', async () => {
    const before = await filesIn('tmp');
    const res = await upload(leadA, versionA, { type: 'sop' }, sop('big.txt', Buffer.alloc(20 * 1024 * 1024 + 1, 'a')));
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/20 MB/);
    expect(await filesIn('tmp')).toEqual(before);
    expect(await t.db.query('SELECT 1 FROM materials')).toHaveLength(0);
  });

  test('a path in the file name cannot place the file anywhere else', async () => {
    const res = await upload(leadA, versionA, { type: 'sop' }, sop('../../../evil.txt', Buffer.from('hi')));
    expect(res.status).toBe(201);
    expect(res.body.material.originalName).not.toMatch(/[\\/]/);
    const [row] = await t.db.query('SELECT stored_name FROM materials WHERE id = ?', [res.body.material.id]);
    expect((await stat(path.join(t.config.uploadDir, 'materials', row.stored_name))).isFile()).toBe(true);
  });

  test('positions count up within a version and type', async () => {
    const fields = { type: 'screenshot', caption: 'c', piiConfirmed: 'true' };
    const a = await upload(leadA, versionA, fields, { name: 'a.png', data: PNG });
    const b = await upload(leadA, versionA, fields, { name: 'b.png', data: PNG });
    expect([a.body.material.position, b.body.material.position]).toEqual([1, 2]);
  });
});

describe('FR-DOC-02: screenshots', () => {
  const shot = (name, data) => ({ name, data });
  const fields = { type: 'screenshot', caption: 'The verify button', piiConfirmed: 'true' };

  test.each([['one.png', PNG, 'image/png'], ['two.jpg', JPEG, 'image/jpeg'], ['three.webp', WEBP, 'image/webp']])(
    'accepts %s with a caption and the personal data confirmation, and it is ready at once', async (name, data, mime) => {
      const res = await upload(leadA, versionA, fields, shot(name, data));
      expect(res.status).toBe(201);
      expect(res.body.material).toMatchObject({ type: 'screenshot', mime, caption: 'The verify button', status: 'ready' });
      const [row] = await t.db.query('SELECT pii_confirmed_at FROM materials WHERE id = ?', [res.body.material.id]);
      expect(row.pii_confirmed_at).not.toBeNull();
      expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'extract_document'")).toHaveLength(0);
    });

  test('refuses a missing caption, a missing or false confirmation, and a wrong type', async () => {
    expect((await upload(leadA, versionA, { ...fields, caption: '   ' }, shot('a.png', PNG))).status).toBe(400);
    expect((await upload(leadA, versionA, { type: 'screenshot', caption: 'x' }, shot('a.png', PNG))).status).toBe(400);
    expect((await upload(leadA, versionA, { ...fields, piiConfirmed: 'false' }, shot('a.png', PNG))).status).toBe(400);
    expect((await upload(leadA, versionA, fields, shot('a.gif', Buffer.from('GIF89a....')))).status).toBe(400);
    expect((await upload(leadA, versionA, fields, shot('a.png', JPEG))).status).toBe(400);          // content does not match
    expect((await upload(leadA, versionA, fields, shot('a.pdf', makePdf('x')))).status).toBe(400);  // a document is not a screenshot
    expect(await t.db.query('SELECT 1 FROM materials')).toHaveLength(0);
  });

  test('refuses a screenshot over 5 MB with 413', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    const res = await upload(leadA, versionA, fields, shot('big.png', big));
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/5 MB/);
    expect(await t.db.query('SELECT 1 FROM materials')).toHaveLength(0);
  });
});

describe('who may upload (spec section 4)', () => {
  test('another team gets 404 and a learner 403, and no file is written either way', async () => {
    const before = [await filesIn('materials'), await filesIn('tmp')];
    expect((await upload(leadB, versionA, { type: 'sop' }, sop('a.txt', Buffer.from('a')))).status).toBe(404);
    expect((await upload(learner, versionA, { type: 'sop' }, sop('a.txt', Buffer.from('a')))).status).toBe(403);
    const anon = await request(t.app).post(`/api/materials/for-version/${versionA}`).attach('file', Buffer.from('a'), 'a.txt');
    expect(anon.status).toBe(401);
    expect([await filesIn('materials'), await filesIn('tmp')]).toEqual(before);
  });

  test('only a draft takes uploads, and an unknown version is 404', async () => {
    await t.db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionA]);
    expect((await upload(leadA, versionA, { type: 'sop' }, sop('a.txt', Buffer.from('a')))).status).toBe(409);
    expect((await upload(leadA, 999999, { type: 'sop' }, sop('a.txt', Buffer.from('a')))).status).toBe(404);
  });

  test('an upload without the CSRF token is refused', async () => {
    const res = await leadA.agent.post(`/api/materials/for-version/${versionA}`).field('type', 'sop').attach('file', Buffer.from('a'), 'a.txt');
    expect(res.status).toBe(403);
  });

  test('uploads are limited per person', async () => {
    const { hit } = await import('../server/services/rateLimit.js');
    for (let i = 0; i < 60; i += 1) await hit(t.db, 'upload', String(w.leadA.id), { limit: 60, windowSeconds: 3600 });
    const res = await upload(leadA, versionA, { type: 'sop' }, sop('a.txt', Buffer.from('a')));
    expect(res.status).toBe(429);
  });
});

describe('download (FR-DOC-01: only with permission)', () => {
  const make = async (client, name, data, fields) => (await upload(client, versionA, fields, sop(name, data))).body.material;

  test('a lead downloads an SOP as an attachment with safe headers and the exact bytes', async () => {
    const bytes = makePdf('Step one');
    const material = await make(leadA, 'My "SOP".pdf', bytes, { type: 'sop' });
    const res = await leadA.agent.get(`/api/materials/${material.id}/download`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, bytes)).toBe(0);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''My%20%22SOP%22\.pdf$/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(res.headers['content-security-policy']).toMatch(/sandbox/);
    expect(res.headers['cache-control']).toMatch(/private/);
  });

  test('a screenshot is shown inline as an image, never as HTML', async () => {
    const material = await make(leadA, 'shot.png', PNG, { type: 'screenshot', caption: 'x', piiConfirmed: 'true' });
    const res = await leadA.get(`/api/materials/${material.id}/download`);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
    expect(res.headers['content-disposition']).toMatch(/^inline/);
  });

  test('a text file is served as plain text, even if it contains HTML', async () => {
    const material = await make(leadA, 'page.txt', Buffer.from('<script>alert(1)</script>'), { type: 'sop' });
    const res = await leadA.get(`/api/materials/${material.id}/download`);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  test('a file name with line breaks cannot inject a header', async () => {
    const material = await make(leadA, 'a\r\nX-Evil: 1.txt', Buffer.from('x'), { type: 'sop' });
    const res = await leadA.get(`/api/materials/${material.id}/download`);
    expect(res.headers['x-evil']).toBeUndefined();
  });

  test('another team gets 404, a learner 403, anonymous 401', async () => {
    const material = await make(leadA, 'a.txt', Buffer.from('x'), { type: 'sop' });
    expect((await leadB.get(`/api/materials/${material.id}/download`)).status).toBe(404);
    expect((await learner.get(`/api/materials/${material.id}/download`)).status).toBe(403);
    expect((await request(t.app).get(`/api/materials/${material.id}/download`)).status).toBe(401);
    expect((await admin.get(`/api/materials/${material.id}/download`)).status).toBe(200);
  });

  test('a row whose file has gone missing answers 404 without leaking a path', async () => {
    const material = await make(leadA, 'a.txt', Buffer.from('x'), { type: 'sop' });
    const [row] = await t.db.query('SELECT stored_name FROM materials WHERE id = ?', [material.id]);
    await (await import('../server/storage.js')).deleteStoredFile(t.config.uploadDir, row.stored_name);
    const res = await leadA.get(`/api/materials/${material.id}/download`);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain(t.config.uploadDir);
  });

  test('a stored name that is not valid is refused, never opened', async () => {
    const material = await make(leadA, 'a.txt', Buffer.from('x'), { type: 'sop' });
    await t.db.query("UPDATE materials SET stored_name = '../../outside.txt' WHERE id = ?", [material.id]);
    const res = await leadA.get(`/api/materials/${material.id}/download`);
    expect(res.status).toBe(404);
  });
});

describe('caption, order and deletion', () => {
  const shotFields = { type: 'screenshot', caption: 'First', piiConfirmed: 'true' };
  const addShot = async (caption) => (await upload(leadA, versionA, { ...shotFields, caption }, { name: 'a.png', data: PNG })).body.material;

  test('a lead edits a screenshot caption, which cannot be emptied', async () => {
    const shot = await addShot('Old');
    const res = await leadA.patch(`/api/materials/${shot.id}`, { caption: ' New caption ' });
    expect(res.status).toBe(200);
    expect(res.body.material.caption).toBe('New caption');
    expect((await leadA.patch(`/api/materials/${shot.id}`, { caption: '  ' })).status).toBe(400);
    expect((await leadA.patch(`/api/materials/${shot.id}`, { caption: 'x'.repeat(301) })).status).toBe(400);
    expect((await leadA.patch(`/api/materials/${shot.id}`, {})).status).toBe(400);
    expect((await leadB.patch(`/api/materials/${shot.id}`, { caption: 'x' })).status).toBe(404);
  });

  test('materials are reordered by listing every one of that type exactly once', async () => {
    const [one, two, three] = [await addShot('1'), await addShot('2'), await addShot('3')];
    const order = [three.id, one.id, two.id];
    const res = await leadA.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: order });
    expect(res.status).toBe(200);
    expect(res.body.materials.map((m) => m.id)).toEqual(order);
    expect(res.body.materials.map((m) => m.position)).toEqual([1, 2, 3]);
    expect((await leadA.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: [one.id] })).status).toBe(400);
    expect((await leadA.put(`/api/materials/order/${versionA}`, { type: 'bogus', materialIds: order })).status).toBe(400);
    expect((await leadB.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: order })).status).toBe(404);
  });

  test('deleting removes the row, the file and writes an audit entry', async () => {
    const shot = await addShot('Doomed');
    const [{ stored_name: name }] = await t.db.query('SELECT stored_name FROM materials WHERE id = ?', [shot.id]);
    expect((await leadB.delete(`/api/materials/${shot.id}`)).status).toBe(404);
    expect((await leadA.delete(`/api/materials/${shot.id}`)).status).toBe(204);
    expect(await filesIn('materials')).not.toContain(name);
    expect(await t.db.query('SELECT 1 FROM materials WHERE id = ?', [shot.id])).toHaveLength(0);
    expect((await t.db.query("SELECT target_id FROM audit_log WHERE action = 'material.delete'")).map((r) => r.target_id)).toContain(shot.id);
  });

  test('a file another version still uses is kept (media reuse)', async () => {
    const shot = await addShot('Shared');
    const [row] = await t.db.query('SELECT * FROM materials WHERE id = ?', [shot.id]);
    const other = await createLesson(t.db, await createCourse(t.db, w.teamA.id));
    await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, caption, position, status) VALUES (?, 'screenshot', ?, ?, ?, ?, 'copy', 1, 'ready')", [other.versionId, row.stored_name, row.original_name, row.mime, row.size]);
    expect((await leadA.delete(`/api/materials/${shot.id}`)).status).toBe(204);
    expect(await filesIn('materials')).toContain(row.stored_name);
    await t.db.query('DELETE FROM materials WHERE stored_name = ?', [row.stored_name]);
  });

  test('only a draft can be changed or have materials deleted', async () => {
    const shot = await addShot('Locked');
    await t.db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionA]);
    expect((await leadA.patch(`/api/materials/${shot.id}`, { caption: 'x' })).status).toBe(409);
    expect((await leadA.delete(`/api/materials/${shot.id}`)).status).toBe(409);
    expect((await leadA.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: [shot.id] })).status).toBe(409);
  });

  test('a learner gets 403 on every one of these', async () => {
    const shot = await addShot('Hers');
    expect((await learner.patch(`/api/materials/${shot.id}`, { caption: 'x' })).status).toBe(403);
    expect((await learner.delete(`/api/materials/${shot.id}`)).status).toBe(403);
    expect((await learner.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: [shot.id] })).status).toBe(403);
  });
});

describe('M10: extension spelling', () => {
  const fields = { type: 'screenshot', caption: 'x', piiConfirmed: 'true' };
  test.each([['SHOT.PNG', PNG, 'image/png', 'png'], ['shot.JPEG', JPEG, 'image/jpeg', 'jpg'], ['shot.jpeg', JPEG, 'image/jpeg', 'jpg']])(
    '%s is accepted and stored as .%s', async (name, data, mime, ext) => {
      const res = await upload(leadA, versionA, fields, { name, data });
      expect(res.status).toBe(201);
      expect(res.body.material.mime).toBe(mime);
      const [row] = await t.db.query('SELECT stored_name FROM materials WHERE id = ?', [res.body.material.id]);
      expect(row.stored_name.endsWith(`.${ext}`)).toBe(true);
    });
});

describe('I1: the draft check holds inside the transaction (a status change during the upload)', () => {
  /** Makes the next transaction wait until release(); returns once the route has reached it. */
  const holdNextTransaction = () => {
    const original = t.db.transaction.bind(t.db);
    let release;
    let enter;
    const wait = new Promise((r) => { release = r; });
    const entered = new Promise((r) => { enter = r; });
    vi.spyOn(t.db, 'transaction').mockImplementationOnce(async (work) => { enter(); await wait; return original(work); });
    return { entered, release };
  };
  const flip = (status = 'in_review') => t.db.query('UPDATE lesson_versions SET status = ? WHERE id = ?', [status, versionA]);
  const addShot = async () => (await upload(leadA, versionA, { type: 'screenshot', caption: 'c', piiConfirmed: 'true' }, { name: 'a.png', data: PNG })).body.material;

  test('an upload that was in flight when the version left draft answers 409 and leaves no row and no file', async () => {
    const [filesBefore, tmpBefore] = [await filesIn('materials'), await filesIn('tmp')];
    const gate = holdNextTransaction();
    const pending = upload(leadA, versionA, { type: 'sop' }, sop('late.txt', Buffer.from('late'))).then((r) => r);
    await gate.entered;
    await flip();
    gate.release();
    const res = await pending;
    expect(res.status).toBe(409);
    expect(await t.db.query('SELECT 1 FROM materials')).toHaveLength(0);
    expect(await t.db.query('SELECT 1 FROM jobs')).toHaveLength(0);
    expect(await filesIn('materials')).toEqual(filesBefore);
    expect(await filesIn('tmp')).toEqual(tmpBefore);
  });

  test('a caption change in flight answers 409 and changes nothing', async () => {
    const shot = await addShot();
    const gate = holdNextTransaction();
    const pending = leadA.patch(`/api/materials/${shot.id}`, { caption: 'new' }).then((r) => r);
    await gate.entered;
    await flip();
    gate.release();
    expect((await pending).status).toBe(409);
    expect((await t.db.query('SELECT caption FROM materials WHERE id = ?', [shot.id]))[0].caption).toBe('c');
  });

  test('a delete in flight answers 409 and keeps the row and the file', async () => {
    const shot = await addShot();
    const [{ stored_name: name }] = await t.db.query('SELECT stored_name FROM materials WHERE id = ?', [shot.id]);
    const gate = holdNextTransaction();
    const pending = leadA.delete(`/api/materials/${shot.id}`).then((r) => r);
    await gate.entered;
    await flip();
    gate.release();
    expect((await pending).status).toBe(409);
    expect(await t.db.query('SELECT 1 FROM materials WHERE id = ?', [shot.id])).toHaveLength(1);
    expect(await filesIn('materials')).toContain(name);
  });

  test('the list is read after the lock: a file added while the reorder waits makes it fail instead of leaving a duplicate position', async () => {
    const [one, two] = [await addShot(), await addShot()];
    const gate = holdNextTransaction();
    const pending = leadA.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: [two.id, one.id] }).then((r) => r);
    await gate.entered;
    await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'c.png', 'image/png', 1, 3, 'ready')", [versionA, `${'c'.repeat(32)}.png`]);
    gate.release();
    const res = await pending;
    expect(res.status).toBe(400);
    expect((await t.db.query('SELECT position FROM materials WHERE lesson_version_id = ? ORDER BY id', [versionA])).map((r) => r.position)).toEqual([1, 2, 3]);
  });

  test('a reorder in flight answers 409 and keeps the order', async () => {
    const [one, two] = [await addShot(), await addShot()];
    const gate = holdNextTransaction();
    const pending = leadA.put(`/api/materials/order/${versionA}`, { type: 'screenshot', materialIds: [two.id, one.id] }).then((r) => r);
    await gate.entered;
    await flip();
    gate.release();
    expect((await pending).status).toBe(409);
    const rows = await t.db.query('SELECT id FROM materials WHERE lesson_version_id = ? ORDER BY position', [versionA]);
    expect(rows.map((r) => r.id)).toEqual([one.id, two.id]);
  });
});

describe('I2: parallel first uploads', () => {
  test('five parallel first uploads of one type all succeed with positions 1 to 5', async () => {
    const { versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id));
    const tmpBefore = await filesIn('tmp');
    const fields = { type: 'screenshot', caption: 'c', piiConfirmed: 'true' };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => upload(leadA, versionId, fields, { name: 'p.png', data: PNG })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(results.map((r) => r.body.material.position).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(await filesIn('tmp')).toEqual(tmpBefore);
  });

  test('five parallel first SOP uploads to an SOP lesson: one succeeds, four are refused, one row stays', async () => {
    const { versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id), 'SOP', 'sop');
    const tmpBefore = await filesIn('tmp');
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => upload(leadA, versionId, { type: 'sop' }, sop(`p${i}.txt`, Buffer.from(`p${i}`)))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await t.db.query("SELECT 1 FROM materials WHERE lesson_version_id = ? AND type = 'sop'", [versionId])).toHaveLength(1);
    expect(await filesIn('tmp')).toEqual(tmpBefore);
  });
});
