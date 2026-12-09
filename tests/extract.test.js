import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { extractDocumentHandler } from '../server/handlers/extractDocument.js';
import { MAX_RETRIES } from '../server/jobs.js';
import { EXTRACT_LIMITS, extractChunks, withTimeout } from '../server/services/documents.js';
import { materialsDir } from '../server/storage.js';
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
  ({ versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id), 'Verify the file', 'sop'));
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

  test('a Word document that expands beyond the limit is refused before it is read', async () => {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    zip.file('word/document.xml', Buffer.alloc(200_000, 'a'));       // compresses to a few hundred bytes
    zip.file('word/other.xml', Buffer.alloc(200_000, 'b'));
    const bomb = await file('bomb.docx', await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    const saved = EXTRACT_LIMITS.docxBytes;
    try {
      EXTRACT_LIMITS.docxBytes = 300_000;
      await expect(extractChunks(bomb, 'docx')).rejects.toThrow(/expands to more than the system can read/);
      EXTRACT_LIMITS.docxBytes = 500_000;
      await expect(extractChunks(await file('ok.docx', await makeDocx(['Fine.'])), 'docx')).resolves.toMatchObject({ hasText: true });
    } finally { EXTRACT_LIMITS.docxBytes = saved; }
    expect(saved).toBe(100 * 1024 * 1024);
    const { ExtractError } = await import('../server/services/documents.js');
    EXTRACT_LIMITS.docxBytes = 300_000;
    try { await expect(extractChunks(bomb, 'docx')).rejects.toBeInstanceOf(ExtractError); } finally { EXTRACT_LIMITS.docxBytes = saved; }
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

const addSopFile = async (ext, data) => {
  const stored = `${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}.${ext}`;
  await writeFile(path.join(await materialsDir(dir), stored), data);
  const row = await t.db.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, ?, 'x/y', 1, 1, 'processing')", [versionId, stored, `doc.${ext}`]);
  return row.insertId;
};
const runHandler = (materialId, attempt = 1) => extractDocumentHandler({ uploadDir: dir })({ materialId }, { db: t.db, attempt });
const stateOf = async (id) => (await t.db.query('SELECT status, extract_error FROM materials WHERE id = ?', [id]))[0];

const withLimits = async (over, work) => {
  const saved = { ...EXTRACT_LIMITS };
  Object.assign(EXTRACT_LIMITS, over);
  try { return await work(); } finally { Object.assign(EXTRACT_LIMITS, saved); }
};

describe('chunker edge cases (FR-DOC-03)', () => {
  test('CRLF line endings give the same pieces as LF', async () => {
    const { chunks } = await extractChunks(await file('crlf.txt', 'One.\r\n\r\nTwo.\r\n\r\nThree.'), 'txt');
    expect(chunks.map((c) => c.text)).toEqual(['One.\n\nTwo.\n\nThree.']);
    const md = await extractChunks(await file('crlf.md', '# A\r\nbody\r\n\r\n# B\r\nmore\r\n'), 'md');
    expect(md.chunks).toEqual([{ heading: 'A', text: 'body' }, { heading: 'B', text: 'more' }]);
  });

  test('a single word longer than 2000 characters is cut, not lost', async () => {
    const word = 'a'.repeat(4500);
    const { chunks } = await extractChunks(await file('word.txt', word), 'txt');
    expect(chunks.every((c) => c.text.length <= 2000)).toBe(true);
    expect(chunks.map((c) => c.text).join('')).toBe(word);
  });

  test('a paragraph of exactly 2000 characters is not split', async () => {
    const { chunks } = await extractChunks(await file('exact.txt', 'b'.repeat(2000)), 'txt');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toHaveLength(2000);
  });

  test('a multi-page PDF gives one named piece per page', async () => {
    const { chunks } = await extractChunks(await file('multi.pdf', makePdf(['First page text', 'Second page text', 'Third page text'])), 'pdf');
    expect(chunks.map((c) => c.heading)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(chunks[1].text).toContain('Second page text');
  });

  test('a heading with closing hashes is stored without them', async () => {
    const { chunks } = await extractChunks(await file('closing.md', '# Title ##\nBody.\n'), 'md');
    expect(chunks).toEqual([{ heading: 'Title', text: 'Body.' }]);
  });

  test('a UTF-8 byte order mark is removed from TXT and MD files', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const txt = await extractChunks(await file('bom.txt', Buffer.concat([bom, Buffer.from('Hello.')])), 'txt');
    expect(txt.chunks[0].text).toBe('Hello.');
    const md = await extractChunks(await file('bom.md', Buffer.concat([bom, Buffer.from('# Title\nBody.')])), 'md');
    expect(md.chunks).toEqual([{ heading: 'Title', text: 'Body.' }]);
  });

  test('a heading directly followed by another heading makes no empty piece', async () => {
    const { chunks } = await extractChunks(await file('empty.md', '# One\n## Two\nText.\n'), 'md');
    expect(chunks).toEqual([{ heading: 'Two', text: 'Text.' }]);
  });

  test('lines starting with # inside a code fence are not headings', async () => {
    const { chunks } = await extractChunks(await file('fence.md', '# Real\nBefore.\n```bash\n# not a heading\necho hi\n```\nAfter.\n'), 'md');
    expect(chunks.map((c) => c.heading)).toEqual(['Real']);
    expect(chunks[0].text).toContain('# not a heading');
    expect(chunks[0].text).toContain('After.');
  });
});

describe('extraction bounds (FR-DOC-03)', () => {
  test('a PDF with more pages than the limit is refused', async () => {
    await withLimits({ pages: 2 }, () => expect(extractChunks(path.join(dir, 'multi.pdf'), 'pdf')).rejects.toThrow(/too large to read \(limit: 2 pages\)/));
  });

  test('more text than the limit is refused for text files', async () => {
    await withLimits({ chars: 1000 }, () => expect(extractChunks(path.join(dir, 'exact.txt'), 'txt')).rejects.toThrow(/more text than the system can read/));
  });

  test('more pieces than the limit is refused while chunking', async () => {
    const big = Array.from({ length: 5 }, (_, i) => `${i}`.repeat(1500)).join('\n\n');
    const p = await file('many.txt', big);
    await withLimits({ chunks: 3 }, () => expect(extractChunks(p, 'txt')).rejects.toThrow(/more text than the system can read/));
  });

  test('withTimeout rejects a slow job and always clears its timer', async () => {
    const spy = vi.spyOn(globalThis, 'clearTimeout');
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow('This document took too long to read');
    expect(await withTimeout(Promise.resolve(7), 1000)).toBe(7);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  test('extractChunks gives up on a document that takes longer than the budget', async () => {
    const p = await file('long.pdf', makePdf(Array.from({ length: 200 }, (_, i) => `Page ${i} text`)));
    await withLimits({ millis: 1 }, () => expect(extractChunks(p, 'pdf')).rejects.toThrow('This document took too long to read'));
  });

  test('a document that takes too long fails the material at once, without a retry', async () => {
    const id = await addSopFile('pdf', makePdf('Some text'));
    const extract = () => withTimeout(new Promise(() => {}), 5);
    await expect(extractDocumentHandler({ uploadDir: dir, extract })({ materialId: id }, { db: t.db, attempt: 1 })).resolves.toBeUndefined();
    expect(await stateOf(id)).toMatchObject({ status: 'failed', extract_error: 'This document took too long to read.' });
  });

  test('limit failures are stored as failed with their message and are not retried', async () => {
    const id = await addSopFile('pdf', makePdf(['a', 'b', 'c']));
    await withLimits({ pages: 2 }, () => expect(runHandler(id, 1)).resolves.toBeUndefined());
    expect(await stateOf(id)).toMatchObject({ status: 'failed', extract_error: expect.stringContaining('limit: 2 pages') });
  });
});

describe('extract_document job: errors and retries', () => {
  const failingDb = (failOn) => ({
    query: (...a) => t.db.query(...a),
    transaction: (work) => t.db.transaction((tx) => work({
      query: (sql, params) => (failOn(sql) ? Promise.reject(new Error(`connection lost at ${dir}`)) : tx.query(sql, params)),
    })),
  });
  const brokenDb = failingDb((sql) => /UPDATE materials/.test(sql));

  test('a transient database error is rethrown and leaves the material processing (attempts 1 and MAX_RETRIES)', async () => {
    for (const attempt of [1, MAX_RETRIES]) {
      const id = await addSopFile('md', Buffer.from('# A\nText.\n'));
      await expect(extractDocumentHandler({ uploadDir: dir })({ materialId: id }, { db: brokenDb, attempt })).rejects.toThrow('connection lost');
      expect(await stateOf(id)).toEqual({ status: 'processing', extract_error: null });
      expect(await t.db.query('SELECT id FROM material_chunks WHERE material_id = ?', [id])).toHaveLength(0);   // rolled back
    }
  });

  test('on the last attempt the material is marked failed with a safe message, and the error is still thrown', async () => {
    const id = await addSopFile('md', Buffer.from('# A\nText.\n'));
    await expect(extractDocumentHandler({ uploadDir: dir })({ materialId: id }, { db: brokenDb, attempt: MAX_RETRIES + 1 })).rejects.toThrow('connection lost');
    const s = await stateOf(id);
    expect(s.status).toBe('failed');
    expect(s.extract_error).toMatch(/try again/i);
    expect(s.extract_error).not.toContain(dir);
  });

  test('a good run after a rolled-back attempt leaves exactly one set of chunks', async () => {
    const id = await addSopFile('md', Buffer.from('# A\nText.\n'));
    await expect(extractDocumentHandler({ uploadDir: dir })({ materialId: id }, { db: brokenDb, attempt: 1 })).rejects.toThrow();
    await runHandler(id, 2);
    expect(await stateOf(id)).toEqual({ status: 'ready', extract_error: null });
    expect(await t.db.query('SELECT id FROM material_chunks WHERE material_id = ?', [id])).toHaveLength(1);
  });

  test.each(['EMFILE', 'EIO', 'EBUSY', 'EAGAIN'])('a %s read error is retried, not treated as a damaged file', async (code) => {
    const id = await addSopFile('txt', Buffer.from('x'));
    const extract = async () => { throw Object.assign(new Error(`${code} at ${dir}`), { code }); };
    await expect(extractDocumentHandler({ uploadDir: dir, extract })({ materialId: id }, { db: t.db, attempt: 1 })).rejects.toThrow(code);
    expect(await stateOf(id)).toEqual({ status: 'processing', extract_error: null });
    await expect(extractDocumentHandler({ uploadDir: dir, extract })({ materialId: id }, { db: t.db, attempt: MAX_RETRIES + 1 })).rejects.toThrow(code);
    const s = await stateOf(id);
    expect(s.status).toBe('failed');
    expect(s.extract_error).not.toContain(dir);
  });

  test('the no-text message does not mention a control that does not exist', async () => {
    const id = await addSopFile('pdf', makePdf(''));
    await runHandler(id);
    expect((await stateOf(id)).extract_error).toBe('No text was found. This may be a scanned document. Upload a version with selectable text.');
  });

  test('250 chunks are stored in batches and a second run replaces them', async () => {
    const text = Array.from({ length: 250 }, (_, i) => `${i % 10}`.repeat(1500)).join('\n\n');
    const id = await addSopFile('txt', Buffer.from(text));
    await runHandler(id);
    await runHandler(id);
    const rows = await t.db.query('SELECT position FROM material_chunks WHERE material_id = ? ORDER BY position', [id]);
    expect(rows).toHaveLength(250);
    expect(rows[0].position).toBe(1);
    expect(rows[249].position).toBe(250);
  });
});
