import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { VideoServiceError } from '../server/video/mux.js';

let t, w, leadA, courseA, lessonId, versionId, draftId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id);
  leadA = await signedIn(t.app, w.leadA.email);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  await t.db.query('DELETE FROM audit_log');
  ({ lessonId, versionId } = await createLesson(t.db, courseA, 'Verify the file'));
  t.video.calls.length = 0;
  t.video.clearAnswers();
});

const q = (sql, params) => t.db.query(sql, params);
const addVideo = async (vid, over = {}) => {
  const cols = { status: 'ready', mux_asset_id: `as_${vid}`, mux_playback_id: `pb_${vid}`, mux_track_id: `tr_${vid}`, transcript_status: 'ready', transcript_checked_at: new Date(), duration_seconds: 60, ...over };
  const names = Object.keys(cols);
  const row = await q(`INSERT INTO videos (lesson_version_id, ${names.join(', ')}) VALUES (?, ${names.map(() => '?').join(', ')})`, [vid, ...Object.values(cols)]);
  return row.insertId;
};
const secondVersion = async () => {
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
  draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
  return draftId;
};
const versionUrl = (v) => `/api/lessons/${lessonId}/versions/${v}`;
const audits = async (action) => (await q('SELECT target_id FROM audit_log WHERE action = ?', [action])).length;
const statusOf = async (v) => (await q('SELECT status FROM lesson_versions WHERE id = ?', [v]))[0].status;

describe('video delete: a version submitted during the Mux call can never be published without its video (FR-VID-01, FR-PUB-02)', () => {
  test('DELETE /api/videos/:id', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_x' });
    t.video.onCall('deleteAsset', async () => { expect((await leadA.post(`${versionUrl(versionId)}/submit`, {})).status).toBe(200); });
    const res = await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect(res.status).toBe(409);
    expect(await statusOf(versionId)).toBe('in_review');
    const [row] = await q('SELECT status, error_message FROM videos WHERE id = ?', [id]);
    expect(row).toEqual({ status: 'errored', error_message: 'This video is being deleted.' });
    const publish = await leadA.post(`${versionUrl(versionId)}/publish`, {});
    expect(publish.status).toBe(422);
    expect(publish.body.problems.map((p) => p.code)).toContain('video_not_ready');
    expect((await q('SELECT published_version_id FROM lessons WHERE id = ?', [lessonId]))[0].published_version_id).toBeNull();
    expect(await audits('video.delete')).toBe(0);
  });

  test('DELETE a draft version', async () => {
    const draft = await secondVersion();
    const own = await addVideo(draft, { mux_asset_id: 'as_own', mux_playback_id: 'pb_own' });
    t.video.onCall('deleteAsset', async () => { expect((await leadA.post(`${versionUrl(draft)}/submit`, {})).status).toBe(200); });
    const res = await leadA.delete(versionUrl(draft), { confirm: true });
    expect(res.status).toBe(409);
    expect(await statusOf(draft)).toBe('in_review');
    expect((await q('SELECT status FROM videos WHERE id = ?', [own]))[0].status).toBe('errored');
    const publish = await leadA.post(`${versionUrl(draft)}/publish`, {});
    expect(publish.status).toBe(422);
    expect(publish.body.problems.map((p) => p.code)).toContain('video_not_ready');
    expect(await audits('version.delete')).toBe(0);
    expect(await audits('version.submit')).toBe(1);
  });

  test('when Mux fails the row stays errored (the lead can delete again), and a retry succeeds', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_y' });
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(502);
    expect((await q('SELECT status FROM videos WHERE id = ?', [id]))[0].status).toBe('errored');
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(await q('SELECT 1 FROM videos WHERE id = ?', [id])).toHaveLength(0);
    expect(await audits('video.delete')).toBe(1);
  });

  test('a late ready event cannot bring a video that is being deleted back to ready', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_z' });
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    await leadA.delete(`/api/videos/${id}`, { confirm: true });
    const { applyAsset } = await import('../server/services/videoEvents.js');
    await applyAsset(t.db, { id: 'as_z', status: 'ready', passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb', errorMessage: null, tracks: [] });
    expect((await q('SELECT status FROM videos WHERE id = ?', [id]))[0].status).toBe('errored');
  });
});

describe('error log label', () => {
  test('a refused request is logged under a generic label, not as a video request', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_log' });
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await leadA.delete(`/api/videos/${id}`, { confirm: true });
      expect(log.mock.calls.map((c) => c[0])).toContain('[app] request refused:');
      expect(log.mock.calls.map((c) => c[0])).not.toContain('[app] video request refused:');
    } finally { log.mockRestore(); }
  });
});

describe('video delete right after an upload finished (FR-VID-01)', () => {
  const uploadOnly = (uploadId, over = {}) => addVideo(versionId, { status: 'uploading', mux_asset_id: null, mux_playback_id: null, mux_track_id: null, transcript_status: 'none', transcript_checked_at: null, mux_upload_id: uploadId, ...over });

  test('an upload that already produced an asset gets that asset deleted', async () => {
    const id = await uploadOnly('up_a');
    t.video.uploadsById.set('up_a', { id: 'up_a', status: 'asset_created', assetId: 'as_new', url: null });
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_new']);
    expect(t.video.callsTo('cancelUpload')).toHaveLength(0);
  });

  test('a still-waiting upload is cancelled', async () => {
    const id = await uploadOnly('up_b');
    t.video.uploadsById.set('up_b', { id: 'up_b', status: 'waiting', assetId: null, url: 'https://storage.example/x' });
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('cancelUpload')[0].args).toEqual(['up_b']);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
  });

  test('a refused cancel (credentials) is shown, and the row stays, marked errored', async () => {
    const id = await uploadOnly('up_c');
    t.video.uploadsById.set('up_c', { id: 'up_c', status: 'waiting', assetId: null, url: 'https://storage.example/x' });
    t.video.failNext('cancelUpload', new VideoServiceError(502, 'The video service rejected our credentials. Tell an administrator.'));
    const res = await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/credentials/);
    expect((await q('SELECT status FROM videos WHERE id = ?', [id]))[0].status).toBe('errored');
  });

  test('an upload another row also refers to is neither cancelled nor looked up', async () => {
    const id = await uploadOnly('up_d');
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    const draft = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect((await q('SELECT mux_upload_id FROM videos WHERE lesson_version_id = ?', [draft]))[0].mux_upload_id).toBe('up_d');
    t.video.calls.length = 0;
    const draftVideo = (await q('SELECT id FROM videos WHERE lesson_version_id = ?', [draft]))[0].id;
    expect((await leadA.delete(`/api/videos/${draftVideo}`, { confirm: true })).status).toBe(204);
    expect(t.video.calls.map((c) => c.name)).toEqual([]);
    expect(id).toBeTruthy();
  });

  test('deleting a draft whose video row has no asset takes the same upload branch', async () => {
    const draft = await secondVersion();
    await uploadOnlyFor(draft, 'up_e');
    t.video.uploadsById.set('up_e', { id: 'up_e', status: 'asset_created', assetId: 'as_e', url: null });
    expect((await leadA.delete(versionUrl(draft), { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_e']);
  });
});
const uploadOnlyFor = (vid, uploadId) => t.db.query("INSERT INTO videos (lesson_version_id, status, mux_upload_id) VALUES (?, 'uploading', ?)", [vid, uploadId]);

describe('Mux no longer knows the upload (FR-VID-01, FR-PUB-01)', () => {
  const uploadOnly = (vid, uploadId, over = {}) => addVideo(vid, { status: 'uploading', mux_asset_id: null, mux_playback_id: null, mux_track_id: null, transcript_status: 'none', transcript_checked_at: null, mux_upload_id: uploadId, ...over });

  test('deleting a video whose upload Mux answers 404 for succeeds, with nothing to cancel', async () => {
    const id = await uploadOnly(versionId, 'up_gone');
    t.video.answerNext('getUpload', null);
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(await q('SELECT 1 FROM videos WHERE id = ?', [id])).toHaveLength(0);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await audits('video.delete')).toBe(1);
  });

  test('deleting a draft whose video upload Mux answers 404 for succeeds', async () => {
    const draft = await secondVersion();
    await uploadOnly(draft, 'up_gone2');
    t.video.answerNext('getUpload', null);
    expect((await leadA.delete(versionUrl(draft), { confirm: true })).status).toBe(204);
    expect(await q('SELECT 1 FROM lesson_versions WHERE id = ?', [draft])).toHaveLength(0);
  });

  test('the reconcile job marks a video whose upload Mux no longer has as errored, in plain words', async () => {
    const id = await uploadOnly(versionId, 'up_gone3');
    await q('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    t.video.answerNext('getUpload', null);
    const { reconcileVideosHandler } = await import('../server/handlers/reconcileVideos.js');
    await reconcileVideosHandler({ video: t.video })({}, { db: t.db });
    const [row] = await q('SELECT status, error_message FROM videos WHERE id = ?', [id]);
    expect(row).toEqual({ status: 'errored', error_message: 'Mux no longer has this upload. Upload the video again.' });
  });
});

describe('the "being deleted" row (FR-VID-01)', () => {
  test('uploading a new video while the row is errored and being deleted says to delete it again', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_stuck' });
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    await leadA.delete(`/api/videos/${id}`, { confirm: true });
    const res = await leadA.post('/api/videos', { versionId });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This video is being deleted. Delete it again to remove it, then upload a new one.');
  });

  test('an ordinary existing video keeps the old message', async () => {
    await addVideo(versionId);
    const res = await leadA.post('/api/videos', { versionId });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This version already has a video. Delete it first.');
  });
});

describe('video.delete audit (FR-VID-01)', () => {
  const auditRows = async () => (await q("SELECT details FROM audit_log WHERE action = 'video.delete'")).map((r) => (typeof r.details === 'string' ? JSON.parse(r.details) : r.details));

  test('records the asset that was deleted, also one found through the upload', async () => {
    const id = await addVideo(versionId, { status: 'uploading', mux_asset_id: null, mux_playback_id: null, mux_track_id: null, transcript_status: 'none', transcript_checked_at: null, mux_upload_id: 'up_f' });
    t.video.uploadsById.set('up_f', { id: 'up_f', status: 'asset_created', assetId: 'as_found', url: null });
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect((await auditRows())[0]).toMatchObject({ assetId: 'as_found' });
  });

  test('records the asset id of a plain delete', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_plain' });
    await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect((await auditRows())[0]).toMatchObject({ assetId: 'as_plain' });
  });

  test('two concurrent deletes of the same video write one audit entry and both answer 204', async () => {
    const id = await addVideo(versionId, { mux_asset_id: 'as_twice' });
    let second;
    t.video.onCall('deleteAsset', async () => { second = await leadA.delete(`/api/videos/${id}`, { confirm: true }); });
    const first = await leadA.delete(`/api/videos/${id}`, { confirm: true });
    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(await audits('video.delete')).toBe(1);
  });
});

describe('a cancel that was refused means the upload finished meanwhile (FR-VID-01)', () => {
  test('the asset that now exists is deleted', async () => {
    const id = await addVideo(versionId, { status: 'uploading', mux_asset_id: null, mux_playback_id: null, mux_track_id: null, transcript_status: 'none', transcript_checked_at: null, mux_upload_id: 'up_race' });
    t.video.answerNext('getUpload',
      { id: 'up_race', status: 'waiting', assetId: null, url: 'https://storage.example/x' },
      { id: 'up_race', status: 'asset_created', assetId: 'as_race', url: null });
    t.video.failNext('cancelUpload', Object.assign(new Error('not waiting'), { status: 400 }));
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('getUpload')).toHaveLength(2);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_race']);
  });

  test('a cancel that worked does not delete anything', async () => {
    const id = await addVideo(versionId, { status: 'uploading', mux_asset_id: null, mux_playback_id: null, mux_track_id: null, transcript_status: 'none', transcript_checked_at: null, mux_upload_id: 'up_ok' });
    t.video.uploadsById.set('up_ok', { id: 'up_ok', status: 'waiting', assetId: null, url: 'https://storage.example/x' });
    expect((await leadA.delete(`/api/videos/${id}`, { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
  });
});

describe('deleting a draft: files read inside the final transaction (FR-PUB-02, FR-DOC-01)', () => {
  test('a material that lands while the final step waits for its lock is removed from disk with the draft', async () => {
    const { materialsDir } = await import('../server/storage.js');
    const { access, writeFile } = await import('node:fs/promises');
    const path = (await import('node:path')).default;
    const dir = await materialsDir(t.config.uploadDir);
    const late = `${'7'.repeat(32)}.txt`;
    await writeFile(path.join(dir, late), 'text');
    const draft = await secondVersion();
    await addVideo(draft, { mux_asset_id: 'as_late' });
    // While Mux is "working", another transaction takes the lesson lock, so the final step has to wait for it; the material
    // is added only after that wait has begun. A file list read before the lock would miss it.
    let holder;
    t.video.onCall('deleteAsset', async () => {
      let locked;
      const isLocked = new Promise((resolve) => { locked = resolve; });
      holder = t.db.transaction(async (tx) => {
        await tx.query('SELECT id FROM lessons WHERE id = ? FOR UPDATE', [lessonId]);
        locked();
        await new Promise((resolve) => setTimeout(resolve, 700));
        await tx.query("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'late.txt', 'text/plain', 1, 1, 'ready')", [draft, late]);
      });
      await isLocked;
    });
    expect((await leadA.delete(versionUrl(draft), { confirm: true })).status).toBe(204);
    await holder;
    await expect(access(path.join(dir, late))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('POST /api/videos checks the draft inside the transaction (FR-VID-01)', () => {
  test('a version submitted between the pre-check and the insert gets no video row and answers 409', async () => {
    let pending;
    await t.db.transaction(async (tx) => {
      await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
      await tx.query("UPDATE lesson_versions SET status = 'in_review' WHERE id = ?", [versionId]);
      pending = leadA.post('/api/videos', { versionId }).then((r) => r);   // passes the pre-check: the change is not committed yet
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    const res = await pending;
    expect(res.status).toBe(409);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ?', [versionId])).toHaveLength(0);
    expect(t.video.callsTo('createUpload')).toHaveLength(0);
  });
});
