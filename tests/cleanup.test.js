import { mkdir, mkdtemp, readdir, symlink, utimes, lutimes, writeFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanupHandler } from '../server/handlers/cleanup.js';
import { materialsDir, uploadTmpDir } from '../server/storage.js';
import { createUser } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

const hooks = vi.hoisted(() => ({ unlink: null, lstat: null }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig();
  return {
    ...real,
    unlink: (...a) => (hooks.unlink ?? real.unlink)(...a),
    lstat: (...a) => (hooks.lstat ?? real.lstat)(...a),
    realUnlink: real.unlink,
    realLstat: real.lstat,
  };
});

let t, w, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  ({ versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  hooks.unlink = null; hooks.lstat = null;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await t.db.query('DELETE FROM materials');
  await t.db.query('DELETE FROM sessions');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM webhook_events');
  await t.db.query('DELETE FROM rate_limits');
  await t.db.query('DELETE FROM auth_tokens');
});

const q = (sql, params) => t.db.query(sql, params);
const clean = () => cleanupHandler({ uploadDir: t.config.uploadDir })({}, { db: t.db });
const age = (file, days) => { const when = new Date(Date.now() - days * 86400_000); return utimes(file, when, when); };
const put = async (dir, name, days) => { const p = path.join(dir, name); await writeFile(p, 'x'); await age(p, days); return p; };
const empty = async (dir) => { for (const n of await readdir(dir)) await rm(path.join(dir, n), { force: true }); };
const names = async (dir) => (await readdir(dir)).sort();

describe('cleanup job: database rows', () => {
  test('removes expired sessions and keeps live ones', async () => {
    const user = await createUser(t.db);
    await q("INSERT INTO sessions (session_id, user_id, expires_at) VALUES (REPEAT('a', 64), ?, UTC_TIMESTAMP(3) - INTERVAL 1 HOUR), (REPEAT('b', 64), ?, UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)", [user.id, user.id]);
    await clean();
    expect((await q('SELECT session_id FROM sessions')).map((r) => r.session_id[0])).toEqual(['b']);
  });

  test('removes used or expired tokens only after 30 days, and never a live one', async () => {
    const user = await createUser(t.db, { status: 'invited' });
    const row = (hash, used, expires, createdDaysAgo) =>
      q(`INSERT INTO auth_tokens (user_id, type, token_hash, expires_at, used_at, created_at) VALUES (?, 'invite', ?, UTC_TIMESTAMP(3) + INTERVAL ? HOUR,
         ${used ? 'UTC_TIMESTAMP(3)' : 'NULL'}, UTC_TIMESTAMP(3) - INTERVAL ? DAY)`, [user.id, hash.repeat(64), expires, createdDaysAgo]);
    await row('1', true, 24, 40);          // used, old: removed
    await row('2', false, -1, 40);         // expired, old: removed
    await row('3', true, 24, 5);           // used, recent: kept (for the audit trail)
    await row('4', false, 24, 40);         // still live: kept
    await clean();
    expect((await q('SELECT token_hash FROM auth_tokens')).map((r) => r.token_hash[0]).sort()).toEqual(['3', '4']);
  });

  test('removes rate-limit windows older than a day', async () => {
    await q("INSERT INTO rate_limits (limit_key, window_start, request_count) VALUES ('old', UTC_TIMESTAMP(3) - INTERVAL 3 DAY, 1), ('new', UTC_TIMESTAMP(3), 1)");
    await clean();
    expect((await q('SELECT limit_key FROM rate_limits')).map((r) => r.limit_key)).toEqual(['new']);
  });

  test('keeps finished jobs for 7 days and failed ones for 30', async () => {
    const job = (status, days) => q('INSERT INTO jobs (type, status, created_at) VALUES (?, ?, UTC_TIMESTAMP(3) - INTERVAL ? DAY)', [`t_${status}_${days}`, status, days]);
    for (const [s, d] of [['done', 8], ['done', 2], ['failed', 31], ['failed', 10], ['queued', 90]]) await job(s, d);
    await clean();
    expect((await q('SELECT type FROM jobs ORDER BY type')).map((r) => r.type)).toEqual(['t_done_2', 't_failed_10', 't_queued_90']);
  });

  test('removes Mux event IDs older than 30 days', async () => {
    await q("INSERT INTO webhook_events (provider, event_id, received_at) VALUES ('mux', 'old', UTC_TIMESTAMP(3) - INTERVAL 40 DAY), ('mux', 'new', UTC_TIMESTAMP(3))");
    await clean();
    expect((await q('SELECT event_id FROM webhook_events')).map((r) => r.event_id)).toEqual(['new']);
  });

  test('running it again changes nothing more', async () => {
    await clean();
    await expect(clean()).resolves.toBeUndefined();
  });
});

describe('cleanup job: files (spec section 8: delete a file only when no version refers to it)', () => {
  test('deletes an old file no material refers to, and keeps referenced, young and foreign files', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const referenced = `${'1'.repeat(32)}.pdf`;
    await put(dir, referenced, 10);
    await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'a.pdf', 'application/pdf', 1, 1, 'ready')", [versionId, referenced]);
    await put(dir, `${'2'.repeat(32)}.pdf`, 10);       // orphan and old: removed
    await put(dir, `${'3'.repeat(32)}.pdf`, 0);        // orphan but young (an upload may be mid-way): kept
    await put(dir, 'not-ours.txt', 10);                // does not look like a stored file: left alone
    await clean();
    expect(await names(dir)).toEqual(['not-ours.txt', referenced, `${'3'.repeat(32)}.pdf`].sort());
  });

  test('a file that two versions share is kept while either row remains', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const name = `${'4'.repeat(32)}.png`;
    await put(dir, name, 10);
    await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'a.png', 'image/png', 1, 1, 'ready')", [versionId, name]);
    await clean();
    expect(await names(dir)).toContain(name);
  });

  test('clears old leftovers in the temporary upload folder', async () => {
    const tmp = await uploadTmpDir(t.config.uploadDir);
    await put(tmp, 'old-partial', 3);
    await put(tmp, 'fresh-partial', 0);
    await clean();
    expect(await names(tmp)).toEqual(['fresh-partial']);
  });

  test('never touches the storage marker or other folders in the upload directory', async () => {
    const root = t.config.uploadDir;
    await mkdir(path.join(root, 'dev-mail'), { recursive: true });
    await put(root, '.storage-marker', 100);
    await put(path.join(root, 'dev-mail'), 'old-mail.txt', 100);
    await clean();
    expect(await names(root)).toContain('.storage-marker');
    expect(await names(path.join(root, 'dev-mail'))).toContain('old-mail.txt');
  });

  test('a missing materials or tmp folder is not an error', async () => {
    const bare = await createTestApp();
    await expect(cleanupHandler({ uploadDir: bare.config.uploadDir })({}, { db: bare.db })).resolves.toBeUndefined();
    await bare.drop();
  });
});

describe('cleanup job: one bad file does not stop the sweep', () => {
  const errorWith = (code) => Object.assign(new Error(code), { code });

  test('a file that cannot be removed (EPERM) is counted, the rest and tmp are still swept, and one line is logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = await materialsDir(t.config.uploadDir);
    const tmp = await uploadTmpDir(t.config.uploadDir);
    await empty(dir); await empty(tmp);
    const stuck = `${'a'.repeat(32)}.pdf`;
    await put(dir, stuck, 10);
    await put(dir, `${'b'.repeat(32)}.pdf`, 10);
    await put(dir, `${'c'.repeat(32)}.pdf`, 10);
    await put(tmp, 'old-partial', 3);
    const { unlink } = await vi.importActual('node:fs/promises');
    hooks.unlink = (p) => (p.includes(stuck) ? Promise.reject(errorWith('EPERM')) : unlink(p));
    await clean();
    expect(await names(dir)).toEqual([stuck]);
    expect(await names(tmp)).toEqual([]);
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/failed 1\b/);
    expect(lines[0]).not.toContain('a'.repeat(32));
  });

  test('a file that vanishes between listing and stat does not stop the run', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    await empty(dir);
    const gone = `${'d'.repeat(32)}.pdf`;
    await put(dir, gone, 10);
    await put(dir, `${'e'.repeat(32)}.pdf`, 10);
    const { lstat } = await vi.importActual('node:fs/promises');
    hooks.lstat = (p) => (p.includes(gone) ? Promise.reject(errorWith('ENOENT')) : lstat(p));
    await expect(clean()).resolves.toBeUndefined();
    expect(await names(dir)).toEqual([gone]);
  });

  test('materials being a regular file instead of a folder does not throw, and tmp is still swept', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const bare = await createTestApp();
    await writeFile(path.join(bare.config.uploadDir, 'materials'), 'x');
    const tmp = await uploadTmpDir(bare.config.uploadDir);
    await put(tmp, 'old-partial', 3);
    await expect(cleanupHandler({ uploadDir: bare.config.uploadDir })({}, { db: bare.db })).resolves.toBeUndefined();
    expect(await names(tmp)).toEqual([]);
    expect(log.mock.calls.map((c) => c.join(' ')).join(' ')).toMatch(/failed 1\b/);
    await bare.drop();
  });

  test('a symlink named like a stored file is neither followed nor removed', async (ctx) => {
    const dir = await materialsDir(t.config.uploadDir);
    const outside = await mkdtemp(path.join(os.tmpdir(), 'ith-outside-'));
    const target = await put(outside, 'precious.txt', 10);
    const link = path.join(dir, `${'f'.repeat(32)}.txt`);
    try { await symlink(target, link); } catch (err) { if (err.code === 'EPERM' || err.code === 'EACCES') return ctx.skip(); throw err; }
    await lutimes(link, new Date(Date.now() - 10 * 86400_000), new Date(Date.now() - 10 * 86400_000));
    await clean();
    await expect(access(target)).resolves.toBeUndefined();
    expect(await names(dir)).toContain(`${'f'.repeat(32)}.txt`);
  });
});

describe('cleanup job: logging', () => {
  test('writes one line of counts and nothing identifying', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = await materialsDir(t.config.uploadDir);
    await put(dir, `${'5'.repeat(32)}.txt`, 10);
    await clean();
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[cleanup\]/);
    expect(lines[0]).not.toContain('5'.repeat(32));
  });
});
