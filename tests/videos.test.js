import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { fakeVideo } from './helpers/fakeVideo.js';

let t, w, admin, leadA, leadB, learner, versionA, versionB;
beforeAll(async () => {
  t = await createTestApp({ maxStoredVideos: 2 });
  w = await seedWorld(t.db);
  ({ versionId: versionA } = await createLesson(t.db, await createCourse(t.db, w.teamA.id)));
  ({ versionId: versionB } = await createLesson(t.db, await createCourse(t.db, w.teamB.id)));
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM videos');
  t.video.calls.length = 0;
});

const audits = (action) => t.db.query('SELECT actor_id, target_id FROM audit_log WHERE action = ? ORDER BY id', [action]);

describe('POST /api/videos (FR-VID-01)', () => {
  test('a lead gets a direct upload for a draft of their own team', async () => {
    const res = await leadA.post('/api/videos', { versionId: versionA });
    expect(res.status).toBe(201);
    expect(res.body.uploadUrl).toMatch(/^https:\/\//);
    expect(res.body.video).toMatchObject({ versionId: versionA, status: 'uploading', transcriptStatus: 'none', transcriptChecked: false });
    const [row] = await t.db.query('SELECT mux_upload_id, created_by FROM videos WHERE id = ?', [res.body.video.id]);
    expect(row).toEqual({ mux_upload_id: expect.stringMatching(/^up_\d+$/), created_by: w.leadA.id });
    expect(t.video.callsTo('createUpload')[0].args).toEqual({ videoId: res.body.video.id, corsOrigin: 'http://localhost:3000' });
    expect((await audits('video.create')).slice(-1)[0]).toMatchObject({ actor_id: w.leadA.id, target_id: res.body.video.id });
  });

  test('the upload URL is never written to the audit log or the database', async () => {
    const res = await leadA.post('/api/videos', { versionId: versionA });
    const stored = JSON.stringify(await t.db.query('SELECT * FROM videos'));
    const logged = JSON.stringify(await t.db.query('SELECT details FROM audit_log'));
    expect(stored).not.toContain(res.body.uploadUrl);
    expect(logged).not.toContain(res.body.uploadUrl);
  });

  test('a lead cannot add a video to another team lesson: 404; a learner gets 403; anonymous 401', async () => {
    expect((await leadB.post('/api/videos', { versionId: versionA })).status).toBe(404);
    expect((await learner.post('/api/videos', { versionId: versionA })).status).toBe(403);
    expect((await request(t.app).post('/api/videos').send({ versionId: versionA })).status).toBe(401);
    expect(await t.db.query('SELECT 1 FROM videos')).toHaveLength(0);
  });

  test('only a draft can get a video, and a version holds at most one', async () => {
    await t.db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionA]);
    expect((await leadA.post('/api/videos', { versionId: versionA })).status).toBe(409);
    await t.db.query("UPDATE lesson_versions SET status = 'draft' WHERE id = ?", [versionA]);
    expect((await leadA.post('/api/videos', { versionId: versionA })).status).toBe(201);
    const again = await leadA.post('/api/videos', { versionId: versionA });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already has a video/i);
    expect((await leadA.post('/api/videos', { versionId: 'abc' })).status).toBe(404);
  });

  test('refuses with a clear message when the stored-video limit is reached', async () => {
    await t.db.query("INSERT INTO videos (lesson_version_id, mux_asset_id, status) SELECT id, CONCAT('as_', id), 'ready' FROM lesson_versions WHERE id = ?", [versionB]);
    const other = await createLesson(t.db, await createCourse(t.db, w.teamA.id));
    await t.db.query("INSERT INTO videos (lesson_version_id, mux_asset_id, status) VALUES (?, 'as_other', 'ready')", [other.versionId]);
    const res = await leadA.post('/api/videos', { versionId: versionA });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/2 of 2/);
    expect(res.body.error).toMatch(/delete|administrator/i);
    expect(t.video.callsTo('createUpload')).toHaveLength(0);
  });

  test('a video row that shares a Mux asset with another version counts once', async () => {
    const other = await createLesson(t.db, await createCourse(t.db, w.teamA.id));
    await t.db.query("INSERT INTO videos (lesson_version_id, mux_asset_id, status) VALUES (?, 'as_shared', 'ready'), (?, 'as_shared', 'ready')", [versionB, other.versionId]);
    expect((await admin.get('/api/videos/usage')).body).toMatchObject({ stored: 1, limit: 2 });
    expect((await leadA.post('/api/videos', { versionId: versionA })).status).toBe(201);
  });

  test('when Mux refuses, nothing is left behind and the lead sees the safe message', async () => {
    const { VideoServiceError } = await import('../server/video/mux.js');
    t.video.failNext('createUpload', new VideoServiceError(503, 'The video service is busy. Try again in a minute.'));
    const res = await leadA.post('/api/videos', { versionId: versionA });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/busy/);
    expect(await t.db.query('SELECT 1 FROM videos')).toHaveLength(0);
  });

  test('answers 503 when Mux is not set up, while reading the usage still works', async () => {
    const off = await createTestApp({}, { video: fakeVideo({ available: false }) });
    const world = await seedWorld(off.db);
    const lesson = await createLesson(off.db, await createCourse(off.db, world.teamA.id));
    const lead = await signedIn(off.app, world.leadA.email);
    const res = await lead.post('/api/videos', { versionId: lesson.versionId });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/not set up/i);
    expect((await lead.get('/api/videos/usage')).body).toMatchObject({ available: false });
    await off.drop();
  });
});

describe('GET /api/videos/usage and /api/videos/:id', () => {
  test('usage shows the stored count and the limit; unlimited shows null', async () => {
    expect((await leadA.get('/api/videos/usage')).body).toEqual({ available: true, stored: 0, limit: 2 });
    const unlimited = await createTestApp({ maxStoredVideos: 0 });
    const world = await seedWorld(unlimited.db);
    const c = await signedIn(unlimited.app, world.admin.email);
    expect((await c.get('/api/videos/usage')).body.limit).toBeNull();
    await unlimited.drop();
  });

  test('a lead polls the status of their own video; another team gets 404', async () => {
    const made = await leadA.post('/api/videos', { versionId: versionA });
    const id = made.body.video.id;
    await t.db.query("UPDATE videos SET status = 'processing' WHERE id = ?", [id]);
    expect((await leadA.get(`/api/videos/${id}`)).body.video.status).toBe('processing');
    expect((await leadB.get(`/api/videos/${id}`)).status).toBe(404);
    expect((await learner.get(`/api/videos/${id}`)).status).toBe(403);
  });

  test('the response never contains Mux IDs, playback IDs or tokens', async () => {
    const made = await leadA.post('/api/videos', { versionId: versionA });
    await t.db.query("UPDATE videos SET mux_asset_id = 'as_secret', mux_playback_id = 'pb_secret', mux_track_id = 'tr_secret' WHERE id = ?", [made.body.video.id]);
    const text = (await leadA.get(`/api/videos/${made.body.video.id}`)).text;
    for (const secret of ['as_secret', 'pb_secret', 'tr_secret']) expect(text).not.toContain(secret);
  });

  test('a reloaded page can ask again for the URL of an upload that is still waiting', async () => {
    const made = await leadA.post('/api/videos', { versionId: versionA });
    const id = made.body.video.id;
    const again = await leadA.post(`/api/videos/${id}/upload-url`, {});
    expect(again.status).toBe(200);
    expect(again.body.uploadUrl).toBe(made.body.uploadUrl);
    t.video.uploadsById.get((await t.db.query('SELECT mux_upload_id FROM videos WHERE id = ?', [id]))[0].mux_upload_id).status = 'asset_created';
    expect((await leadA.post(`/api/videos/${id}/upload-url`, {})).status).toBe(409);
    expect((await leadB.post(`/api/videos/${id}/upload-url`, {})).status).toBe(404);
  });
});

describe('DELETE /api/videos/:id (spec section 8)', () => {
  const makeReadyVideo = async (versionId, asset = 'as_1') => {
    const result = await t.db.query("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status) VALUES (?, ?, 'pb', 'ready')", [versionId, asset]);
    return result.insertId;
  };

  test('needs confirmation, then deletes the Mux asset and the row, and audits it', async () => {
    const id = await makeReadyVideo(versionA);
    expect((await leadA.delete(`/api/videos/${id}`, {})).status).toBe(400);
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: 'yes' })).status).toBe(400);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    const res = await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect(res.status).toBe(204);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_1']);
    expect(await t.db.query('SELECT 1 FROM videos WHERE id = ?', [id])).toHaveLength(0);
    expect((await audits('video.delete')).slice(-1)[0]).toMatchObject({ actor_id: w.leadA.id, target_id: id });
  });

  test('keeps the Mux asset while another version still refers to it', async () => {
    const id = await makeReadyVideo(versionA, 'as_shared');
    await makeReadyVideo(versionB, 'as_shared');
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await t.db.query("SELECT 1 FROM videos WHERE mux_asset_id = 'as_shared'")).toHaveLength(1);
  });

  test('never deletes the video of a version that is published, in review or archived', async () => {
    const id = await makeReadyVideo(versionA);
    for (const status of ['in_review', 'published', 'archived']) {
      await t.db.query('UPDATE lesson_versions SET status = ? WHERE id = ?', [status, versionA]);
      const res = await leadA.delete(`/api/videos/${id}`, { confirm: true });
      expect(res.status, status).toBe(409);
    }
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    await t.db.query("UPDATE lesson_versions SET status = 'draft' WHERE id = ?", [versionA]);
  });

  test('an upload that never finished is cancelled instead', async () => {
    const made = await leadA.post('/api/videos', { versionId: versionA });
    const [{ mux_upload_id: uploadId }] = await t.db.query('SELECT mux_upload_id FROM videos WHERE id = ?', [made.body.video.id]);
    expect((await leadA.delete(`/api/videos/${made.body.video.id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('cancelUpload')[0].args).toEqual([uploadId]);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
  });

  test('if Mux refuses the deletion the row is kept and the lead sees why', async () => {
    const { VideoServiceError } = await import('../server/video/mux.js');
    const id = await makeReadyVideo(versionA);
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    const res = await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect(res.status).toBe(502);
    expect(await t.db.query('SELECT 1 FROM videos WHERE id = ?', [id])).toHaveLength(1);
  });

  test('another team gets 404, a learner 403, and nothing is deleted', async () => {
    const id = await makeReadyVideo(versionA);
    expect((await leadB.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(404);
    expect((await learner.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(403);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
  });
});
