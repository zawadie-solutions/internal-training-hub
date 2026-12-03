import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { extractDocumentHandler } from '../server/handlers/extractDocument.js';
import { MAX_RETRIES } from '../server/jobs.js';
import { extractChunks } from '../server/services/documents.js';
import { runWorker } from '../server/worker.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { makeDocx, makePdf, PNG } from './helpers/files.js';

let t, w, dir, leadA, leadB, learner, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  dir = await mkdtemp(path.join(os.tmpdir(), 'ith-extract-'));
  ({ versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id)));
  [leadA, leadB, learner] = await Promise.all([w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM materials');
  await t.db.query('DELETE FROM jobs');
});

const file = async (name, data) => { const p = path.join(dir, name); await writeFile(p, data); return p; };

describe('extractChunks (FR-DOC-03)', () => {
  test('plain text is split into paragraphs of at most 2000 characters', async () => {
    const long = `${'word '.repeat(700)}`.trim();                         // 3499 characters, one paragraph
    const { chunks, hasText } = await extractChunks(await file('a.txt', `First paragraph.\n\nSecond paragraph.\n\n${long}`), 'txt');
    expect(hasText).toBe(true);
    expect(chunks.map((c) => c.heading)).toEqual(['', '', '']);
    expect(chunks[0].text).toBe('First paragraph.\n\nSecond paragraph.');
    expect(chunks.every((c) => c.text.length <= 2000)).toBe(true);
    expect(chunks.slice(1).map((c) => c.text).join(' ').replace(/\s+/g, ' ')).toBe(long);
  });

  test('markdown is split at headings and each piece remembers its heading', async () => {
    const { chunks } = await extractChunks(await file('a.md', '# Intro\nWelcome.\n\n## Step 1\nOpen the file.\nCheck the name.\n\n## Step 2\nClick Verify.\n'), 'md');
    expect(chunks).toEqual([
      { heading: 'Intro', text: 'Welcome.' },
      { heading: 'Step 1', text: 'Open the file.\nCheck the name.' },
      { heading: 'Step 2', text: 'Click Verify.' },
    ]);
  });

  test('a Word document gives its paragraphs', async () => {
    const { chunks, hasText } = await extractChunks(await file('a.docx', await makeDocx(['Open the loan file.', 'Click Verify.'])), 'docx');
    expect(hasText).toBe(true);
    expect(chunks.map((c) => c.text).join('\n')).toMatch(/Open the loan file\.\s+Click Verify\./);
  });

  test('a PDF gives one piece per page, named by page', async () => {
    const { chunks } = await extractChunks(await file('a.pdf', makePdf('Step one is to open the file')), 'pdf');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading).toBe('Page 1');
    expect(chunks[0].text).toContain('Step one is to open the file');
  });

  test('a PDF page with no text (a scan) reports hasText false', async () => {
    const result = await extractChunks(await file('scan.pdf', makePdf('')), 'pdf');
    expect(result.hasText).toBe(false);
    expect(result.chunks).toEqual([]);
  });

  test('a file that is not a document of its type throws', async () => {
    await expect(extractChunks(await file('bad.pdf', Buffer.from('%PDF-1.4 this is not really a pdf')), 'pdf')).rejects.toThrow();
    await expect(extractChunks(await file('bad.docx', Buffer.from('not a zip')), 'docx')).rejects.toThrow();
  });
});

describe('extract_document job', () => {
  const addSop = async (ext, data, over = {}) => {
    const stored = `${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}.${ext}`;
    await writeFile(path.join(await (await import('../server/storage.js')).materialsDir(dir), stored), data);
    const row = await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, ?, 'x/y', 1, 1, ?)", [versionId, stored, `doc.${ext}`, over.status ?? 'processing']);
    return row.insertId;
  };
  const run = (materialId, attempt = 1) => extractDocumentHandler({ uploadDir: dir })({ materialId }, { db: t.db, attempt });
  const state = async (id) => (await t.db.query('SELECT status, extract_error FROM materials WHERE id = ?', [id]))[0];
  const chunks = (id) => t.db.query('SELECT position, heading_or_page, text FROM material_chunks WHERE material_id = ? ORDER BY position', [id]);

  test('stores the chunks and marks the material ready', async () => {
    const id = await addSop('md', Buffer.from('# Steps\nOpen the file.\n'));
    await run(id);
    expect(await state(id)).toEqual({ status: 'ready', extract_error: null });
    expect(await chunks(id)).toEqual([{ position: 1, heading_or_page: 'Steps', text: 'Open the file.' }]);
  });

  test('running again replaces the chunks instead of doubling them', async () => {
    const id = await addSop('txt', Buffer.from('One.\n\nTwo.'));
    await run(id);
    await run(id);
    expect(await chunks(id)).toHaveLength(1);
  });

  test('a scanned PDF is flagged no_text, with a message the lead can act on', async () => {
    const id = await addSop('pdf', makePdf(''));
    await run(id);
    expect((await state(id)).status).toBe('no_text');
    expect((await state(id)).extract_error).toMatch(/scanned|no text/i);
    expect(await chunks(id)).toHaveLength(0);
  });

  test('a file that cannot be read fails at once and does not retry', async () => {
    const id = await addSop('pdf', Buffer.from('%PDF-1.4 broken'));
    await expect(run(id, 1)).resolves.toBeUndefined();               // handled: the job is done, no retries
    expect((await state(id)).status).toBe('failed');
    expect((await state(id)).extract_error).toMatch(/could not read/i);
    expect((await state(id)).extract_error).not.toContain(dir);
  });

  test('a missing file fails at once with a clear message', async () => {
    const id = await addSop('txt', Buffer.from('x'));
    await t.db.query("UPDATE materials SET stored_name = ? WHERE id = ?", [`${'e'.repeat(32)}.txt`, id]);
    await run(id);
    expect(await state(id)).toMatchObject({ status: 'failed' });
    expect((await state(id)).extract_error).toMatch(/missing/i);
  });

  test('does nothing for a material that is gone or is a screenshot', async () => {
    await expect(run(999999)).resolves.toBeUndefined();
    const shot = await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'a.png', 'image/png', 1, 1, 'ready')", [versionId, `${'f'.repeat(32)}.png`]);
    await run(shot.insertId);
    expect((await state(shot.insertId)).status).toBe('ready');
  });

  test('through the worker: an uploaded SOP is extracted and searchable', async () => {
    const res = await leadA.agent.post(`/api/materials/for-version/${versionId}`).set('X-CSRF-Token', leadA.csrf)
      .field('type', 'sop').attach('file', Buffer.from('# Closing\nVerify the mortgage statement before closing.\n'), { filename: 'closing.md', contentType: 'text/markdown' });
    expect(res.status).toBe(201);
    // The app saved the file in its own upload folder; run the worker with a handler pointed at the same folder.
    await runWorker({ db: t.db, handlers: { extract_document: extractDocumentHandler({ uploadDir: t.config.uploadDir }) } });
    expect((await state(res.body.material.id)).status).toBe('ready');
    const hits = await t.db.query("SELECT material_id FROM material_chunks WHERE MATCH(text) AGAINST ('mortgage' IN NATURAL LANGUAGE MODE)");
    expect(hits.map((h) => h.material_id)).toContain(res.body.material.id);
  });
});

describe('POST /api/materials/:id/retry', () => {
  const sopRow = async (status) => {
    const row = await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status, extract_error) VALUES (?, 'sop', ?, 'a.pdf', 'application/pdf', 1, 1, ?, 'It broke')", [versionId, `${'a'.repeat(32)}.pdf`, status]);
    return row.insertId;
  };

  test('a failed or no-text SOP goes back to processing and the job is queued again', async () => {
    for (const status of ['failed', 'no_text']) {
      await t.db.query('DELETE FROM jobs');
      const id = await sopRow(status);
      const res = await leadA.post(`/api/materials/${id}/retry`, {});
      expect(res.status, status).toBe(200);
      expect(res.body.material).toMatchObject({ status: 'processing', extractError: null });
      expect((await t.db.query("SELECT payload FROM jobs WHERE type = 'extract_document'")).map((j) => JSON.parse(j.payload))).toEqual([{ materialId: id }]);
    }
  });

  test('refuses a material that is ready, processing or a screenshot, another team (404) and a learner (403)', async () => {
    for (const status of ['ready', 'processing']) expect((await leadA.post(`/api/materials/${await sopRow(status)}/retry`, {})).status).toBe(409);
    const shot = await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'a.png', 'image/png', 1, 1, 'ready')", [versionId, `${'b'.repeat(32)}.png`]);
    expect((await leadA.post(`/api/materials/${shot.insertId}/retry`, {})).status).toBe(409);
    const id = await sopRow('failed');
    expect((await leadB.post(`/api/materials/${id}/retry`, {})).status).toBe(404);
    expect((await learner.post(`/api/materials/${id}/retry`, {})).status).toBe(403);
    expect((await request(t.app).post(`/api/materials/${id}/retry`).send({})).status).toBe(401);
  });
});
