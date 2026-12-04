import request from 'supertest';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { materialsDir } from '../server/storage.js';
import { storedVideoCount } from '../server/services/videos.js';
import { VideoServiceError } from '../server/video/mux.js';

// FR-PUB-01, FR-PUB-02, FR-VID-01, FR-DOC-01: an archived version can be deleted after a confirmation.
let t, w, admin, leadA, leadB, learner, courseA, lessonId, v1;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  await t.db.query('DELETE FROM audit_log');
  ({ lessonId, versionId: v1 } = await createLesson(t.db, courseA, 'Verify the file'));
  t.video.calls.length = 0;
  t.video.clearAnswers();
});

const q = (sql, params) => t.db.query(sql, params);
const url = (v) => `/api/lessons/${lessonId}/versions/${v}`;
const addVideo = async (vid, over = {}) => {
  const cols = { status: 'ready', mux_asset_id: `as_${vid}`, mux_playback_id: `pb_${vid}`, mux_track_id: `tr_${vid}`, transcript_status: 'ready', transcript_checked_at: new Date(), duration_seconds: 60, ...over };
  const names = Object.keys(cols);
  const row = await q(`INSERT INTO videos (lesson_version_id, ${names.join(', ')}) VALUES (?, ${names.map(() => '?').join(', ')})`, [vid, ...Object.values(cols)]);
  await q("INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) VALUES (?, 1, 0, 1000, 'Hello')", [row.insertId]);
  return row.insertId;
};
const addSop = async (vid, name) => {
  const row = await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'sop.txt', 'text/plain', 1, 1, 'ready')", [vid, name]);
  await q("INSERT INTO material_chunks (material_id, position, text) VALUES (?, 1, 'step one')", [row.insertId]);
  return row.insertId;
};
const addVersion = async (no, status, title = `Version ${no}`) => {
  const row = await q('INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, ?, ?, ?)', [lessonId, no, title, status]);
  return row.insertId;
};
/** Version 1 archived, version 2 published. */
const archivedAndPublished = async () => {
  await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [v1]);
  const v2 = await addVersion(2, 'published');
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v2, lessonId]);
  return v2;
};
const exists = async (v) => (await q('SELECT 1 FROM lesson_versions WHERE id = ?', [v])).length === 1;
const audits = async (action) => q('SELECT target_id, details FROM audit_log WHERE action = ?', [action]);
const onDisk = (dir, name) => access(path.join(dir, name)).then(() => true, () => false);
const confirm = { confirm: true };

describe('deleting an archived version', () => {
  test('its own video is deleted from Mux, its rows and files go, the audit entry names the state, and the stored count drops', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const own = `${'a'.repeat(32)}.txt`;
    await writeFile(path.join(dir, own), 'text');
    await addVideo(v1, { mux_asset_id: 'as_old', mux_playback_id: 'pb_old' });
    await addSop(v1, own);
    const v2 = await archivedAndPublished();
    await addVideo(v2, { mux_asset_id: 'as_new', mux_playback_id: 'pb_new' });
    expect(await storedVideoCount(t.db)).toBe(2);

    const res = await leadA.delete(url(v1), confirm);
    expect(res.status).toBe(204);
    expect(t.video.callsTo('deleteAsset').map((c) => c.args)).toEqual([['as_old']]);
    expect(await exists(v1)).toBe(false);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ?', [v1])).toHaveLength(0);
    expect(await q('SELECT 1 FROM materials WHERE stored_name = ?', [own])).toHaveLength(0);
    expect(await onDisk(dir, own)).toBe(false);
    expect(await storedVideoCount(t.db)).toBe(1);
    const [entry, ...rest] = await audits('version.delete');
    expect(rest).toHaveLength(0);
    expect(entry.target_id).toBe(v1);
    expect(typeof entry.details === 'string' ? JSON.parse(entry.details) : entry.details).toEqual({ lessonId, status: 'archived' });
    // The published version is untouched.
    expect(await exists(v2)).toBe(true);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ?', [v2])).toHaveLength(1);
  });

  test('an admin may do it too', async () => {
    await archivedAndPublished();
    expect((await admin.delete(url(v1), confirm)).status).toBe(204);
    expect(await exists(v1)).toBe(false);
  });

  test('a video and files shared with the published version stay, and so does Mux\'s asset', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const shared = `${'b'.repeat(32)}.txt`;
    await writeFile(path.join(dir, shared), 'text');
    await addVideo(v1, { mux_asset_id: 'as_shared', mux_playback_id: 'pb_shared' });
    await addSop(v1, shared);
    const v2 = await archivedAndPublished();
    await addVideo(v2, { mux_asset_id: 'as_shared', mux_playback_id: 'pb_shared' });
    await addSop(v2, shared);

    expect((await leadA.delete(url(v1), confirm)).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await exists(v1)).toBe(false);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ? AND mux_asset_id = ?', [v2, 'as_shared'])).toHaveLength(1);
    expect(await q('SELECT 1 FROM materials WHERE lesson_version_id = ?', [v2])).toHaveLength(1);
    expect(await onDisk(dir, shared)).toBe(true);
  });

  test('media shared with another ARCHIVED version is kept as well', async () => {
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [v1]);
    await addVideo(v1, { mux_asset_id: 'as_two' });
    const v2 = await addVersion(2, 'archived');
    await addVideo(v2, { mux_asset_id: 'as_two' });
    const v3 = await addVersion(3, 'published');
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v3, lessonId]);
    expect((await leadA.delete(url(v1), confirm)).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ?', [v2])).toHaveLength(1);
  });

  test('an archived version can be deleted when no version is published, as long as another remains', async () => {
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [v1]);
    await addVersion(2, 'archived');
    expect((await leadA.delete(url(v1), confirm)).status).toBe(204);
  });
});

describe('what cannot be deleted', () => {
  test('the published version and a version in review answer 409 with the plain message, and nothing is deleted', async () => {
    await addVideo(v1, { mux_asset_id: 'as_pub' });
    await addSop(v1, `${'c'.repeat(32)}.txt`);
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [v1]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v1, lessonId]);
    const review = await addVersion(2, 'in_review');
    await addVideo(review, { mux_asset_id: 'as_review' });
    for (const v of [v1, review]) {
      const res = await leadA.delete(url(v), confirm);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Only a draft or an archived version can be deleted.');
      expect(await exists(v)).toBe(true);
    }
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect((await q("SELECT status FROM videos WHERE mux_asset_id = 'as_pub'"))[0].status).toBe('ready');
    expect((await q("SELECT status FROM videos WHERE mux_asset_id = 'as_review'"))[0].status).toBe('ready');
    expect((await q('SELECT published_version_id FROM lessons WHERE id = ?', [lessonId]))[0].published_version_id).toBe(v1);
    expect(await audits('version.delete')).toHaveLength(0);
  });

  test('the only version of a lesson cannot be deleted, archived or not', async () => {
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [v1]);
    await addVideo(v1, { mux_asset_id: 'as_only' });
    const res = await leadA.delete(url(v1), confirm);
    expect(res.status).toBe(409);
    expect(await exists(v1)).toBe(true);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect((await q("SELECT status FROM videos WHERE mux_asset_id = 'as_only'"))[0].status).toBe('ready');
  });

  test('without confirm: true the answer is 400 and nothing changes', async () => {
    await archivedAndPublished();
    expect((await leadA.delete(url(v1), {})).status).toBe(400);
    expect((await leadA.delete(url(v1), { confirm: 'yes' })).status).toBe(400);
    expect(await exists(v1)).toBe(true);
  });

  test('a draft is still deleted as before', async () => {
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [v1]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v1, lessonId]);
    const draft = await addVersion(2, 'draft');
    await addVideo(draft, { mux_asset_id: 'as_draft' });
    expect((await leadA.delete(url(draft), confirm)).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_draft']);
    const [entry] = await audits('version.delete');
    expect(typeof entry.details === 'string' ? JSON.parse(entry.details) : entry.details).toEqual({ lessonId, status: 'draft' });
  });
});

describe('who may delete', () => {
  test('another team\'s lead gets 404, a learner 403, anonymous 401, and nothing changes', async () => {
    await addVideo(v1, { mux_asset_id: 'as_perm' });
    await archivedAndPublished();
    expect((await leadB.delete(url(v1), confirm)).status).toBe(404);
    expect((await learner.delete(url(v1), confirm)).status).toBe(403);
    expect((await request(t.app).delete(url(v1)).send(confirm)).status).toBe(401);
    expect(await exists(v1)).toBe(true);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await audits('version.delete')).toHaveLength(0);
  });
});

describe('when Mux fails, and two deletes at once', () => {
  test('a Mux failure keeps the version, the video row stays errored with the marker, and a retry succeeds', async () => {
    const id = await addVideo(v1, { mux_asset_id: 'as_fail' });
    await archivedAndPublished();
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    expect((await leadA.delete(url(v1), confirm)).status).toBe(502);
    expect(await exists(v1)).toBe(true);
    expect((await q('SELECT status, error_message FROM videos WHERE id = ?', [id]))[0]).toEqual({ status: 'errored', error_message: 'This video is being deleted.' });
    expect(await audits('version.delete')).toHaveLength(0);
    expect((await leadA.delete(url(v1), confirm)).status).toBe(204);
    expect(await exists(v1)).toBe(false);
    expect(await audits('version.delete')).toHaveLength(1);
  });

  test('a second delete that finishes while the first waits for Mux ends with one deletion, one audit entry and no error', async () => {
    await addVideo(v1, { mux_asset_id: 'as_twice' });
    await archivedAndPublished();
    let second;
    t.video.onCall('deleteAsset', async () => { second = await leadA.delete(url(v1), confirm); });
    const first = await leadA.delete(url(v1), confirm);
    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(await exists(v1)).toBe(false);
    expect(await audits('version.delete')).toHaveLength(1);
  });

  test('two requests sent together both succeed and only one audit entry is written', async () => {
    await addVideo(v1, { mux_asset_id: 'as_parallel' });
    await archivedAndPublished();
    const [a, b] = await Promise.all([leadA.delete(url(v1), confirm), leadA.delete(url(v1), confirm)]);
    expect([a.status, b.status]).toEqual([204, 204]);
    expect(await exists(v1)).toBe(false);
    expect(await audits('version.delete')).toHaveLength(1);
  });
});

describe('the stored-video limit message', () => {
  test('tells the lead that archived versions free space too', async () => {
    const full = await createTestApp({ maxStoredVideos: 1 });
    try {
      const w2 = await seedWorld(full.db);
      const course = await createCourse(full.db, w2.teamA.id);
      const lead = await signedIn(full.app, w2.leadA.email);
      const { versionId } = await createLesson(full.db, course);
      await full.db.query("INSERT INTO videos (lesson_version_id, status, mux_asset_id) VALUES (?, 'ready', 'as_full')", [(await createLesson(full.db, course)).versionId]);
      const res = await lead.post('/api/videos', { versionId });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Video storage is full (1 of 1). Delete an unused draft or archived version to free space, or ask an administrator to raise the limit or change the Mux plan.');
    } finally { await full?.drop(); }
  });
});
