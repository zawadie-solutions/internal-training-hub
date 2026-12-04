import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { reconcileVideosHandler } from '../server/handlers/reconcileVideos.js';
import { applyAsset, handleMuxEvent } from '../server/services/videoEvents.js';
import { DELETING_MESSAGE } from '../server/services/videoRemoval.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, courseId;
beforeAll(async () => {
  t = await createTestApp();
  const w = await seedWorld(t.db);
  courseId = await createCourse(t.db, w.teamA.id);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  await t.db.query('DELETE FROM jobs');
  t.video.assets.clear();
  t.video.uploadsById.clear();
  t.video.calls.length = 0;
});

const stuck = async (cols) => {
  const { versionId } = await createLesson(t.db, courseId);
  const names = Object.keys(cols);
  const row = await t.db.query(`INSERT INTO videos (lesson_version_id, ${names.join(', ')}) VALUES (?, ${names.map(() => '?').join(', ')})`, [versionId, ...Object.values(cols)]);
  await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [row.insertId]);
  return row.insertId;
};
const reconcile = () => reconcileVideosHandler({ video: t.video })({}, { db: t.db });
const get = async (id) => (await t.db.query('SELECT * FROM videos WHERE id = ?', [id]))[0];

describe('reconcile_videos job (spec section 8: a missed webhook)', () => {
  test('a video whose events never arrived becomes ready, with its caption download queued', async () => {
    const id = await stuck({ mux_upload_id: 'up_1', status: 'uploading' });
    t.video.uploadsById.set('up_1', { id: 'up_1', status: 'asset_created', assetId: 'as_1', url: null });
    t.video.assets.set('as_1', { id: 'as_1', status: 'ready', passthrough: String(id), uploadId: 'up_1', durationSeconds: 30, playbackId: 'pb_1', errorMessage: null,
      tracks: [{ id: 'tr_1', type: 'text', status: 'ready', textSource: 'generated_vod' }] });
    await reconcile();
    expect(await get(id)).toMatchObject({ status: 'ready', mux_asset_id: 'as_1', mux_playback_id: 'pb_1', mux_track_id: 'tr_1', transcript_status: 'pending' });
    expect((await t.db.query("SELECT payload FROM jobs WHERE type = 'fetch_transcript'")).map((j) => JSON.parse(j.payload))).toEqual([{ videoId: id }]);
  });

  test('an upload that timed out or was cancelled is marked errored with a plain message', async () => {
    const id = await stuck({ mux_upload_id: 'up_2', status: 'uploading' });
    t.video.uploadsById.set('up_2', { id: 'up_2', status: 'timed_out', assetId: null, url: null });
    await reconcile();
    expect(await get(id)).toMatchObject({ status: 'errored' });
    expect((await get(id)).error_message).toMatch(/upload/i);
  });

  test('a processing video whose asset errored, or vanished, is marked errored', async () => {
    const a = await stuck({ mux_asset_id: 'as_err', status: 'processing' });
    const b = await stuck({ mux_asset_id: 'as_gone', status: 'processing' });
    t.video.assets.set('as_err', { id: 'as_err', status: 'errored', passthrough: String(a), uploadId: null, durationSeconds: null, playbackId: null, errorMessage: 'Bad codec', tracks: [] });
    await reconcile();
    expect(await get(a)).toMatchObject({ status: 'errored', error_message: 'Bad codec' });
    expect(await get(b)).toMatchObject({ status: 'errored' });
  });

  test('a ready video whose transcript never started is nudged: the caption track is found and downloaded', async () => {
    const id = await stuck({ mux_asset_id: 'as_3', mux_playback_id: 'pb_3', status: 'ready', transcript_status: 'pending' });
    t.video.assets.set('as_3', { id: 'as_3', status: 'ready', passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb_3', errorMessage: null,
      tracks: [{ id: 'tr_3', type: 'text', status: 'ready', textSource: 'generated_vod' }] });
    await reconcile();
    expect(await get(id)).toMatchObject({ mux_track_id: 'tr_3' });
    expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript'")).toHaveLength(1);
  });

  test('leaves recent videos and finished ones alone, and only looks at a bounded number each run', async () => {
    const fresh = await stuck({ mux_upload_id: 'up_new', status: 'uploading' });
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [fresh]);
    const done = await stuck({ mux_asset_id: 'as_done', status: 'ready', transcript_status: 'ready' });
    await reconcile();
    expect(t.video.calls.filter((c) => c.name !== 'transcriptUrl')).toHaveLength(0);
    expect((await get(done)).status).toBe('ready');
    for (let i = 0; i < 25; i += 1) await stuck({ mux_asset_id: `as_many_${i}`, status: 'processing' });
    t.video.calls.length = 0;
    await reconcile();
    expect(t.video.callsTo('getAsset').length).toBeLessThanOrEqual(20);
  });

  test('rows that cannot resolve do not starve a later stuck video', async () => {
    for (let i = 0; i < 12; i += 1) await stuck({ status: 'uploading' });                      // no upload id: nothing to ask Mux
    for (let i = 0; i < 12; i += 1) {
      await stuck({ mux_upload_id: `up_wait_${i}`, status: 'uploading' });                     // Mux says: still waiting
      t.video.uploadsById.set(`up_wait_${i}`, { id: `up_wait_${i}`, status: 'waiting', assetId: null, url: 'https://storage.example/u' });
    }
    const real = await stuck({ mux_asset_id: 'as_real', status: 'processing' });
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 11 MINUTE WHERE id = ?', [real]);
    t.video.assets.set('as_real', { id: 'as_real', status: 'ready', passthrough: String(real), uploadId: null, durationSeconds: 5, playbackId: 'pb_real', errorMessage: null, tracks: [] });
    for (let run = 0; run < 3; run += 1) await reconcile();
    expect((await get(real)).status).toBe('ready');
  });

  test('an upload row with no upload id, and an upload still waiting, move to the back of the queue', async () => {
    const none = await stuck({ status: 'uploading' });
    const waiting = await stuck({ mux_upload_id: 'up_w', status: 'uploading' });
    t.video.uploadsById.set('up_w', { id: 'up_w', status: 'waiting', assetId: null, url: 'https://storage.example/u' });
    await reconcile();
    for (const id of [none, waiting]) {
      const [row] = await t.db.query('SELECT updated_at > UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE AS fresh FROM videos WHERE id = ?', [id]);
      expect(Number(row.fresh)).toBe(1);
    }
  });

  test('a pending video with a known caption track and no open job (a lost job) is re-queued once, and not again while that job is open', async () => {
    const id = await stuck({ mux_asset_id: 'as_l', mux_playback_id: 'pb_l', mux_track_id: 'tr_l', status: 'ready', transcript_status: 'pending' });
    t.video.assets.set('as_l', { id: 'as_l', status: 'ready', passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb_l', errorMessage: null,
      tracks: [{ id: 'tr_l', type: 'text', status: 'ready', textSource: 'generated_vod' }] });
    await reconcile();
    const open = () => t.db.query("SELECT payload FROM jobs WHERE type = 'fetch_transcript' AND status IN ('queued', 'running')");
    expect(await open()).toEqual([{ payload: JSON.stringify({ videoId: id }) }]);
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    await reconcile();
    expect(await open()).toHaveLength(1);
    // a job for another video does not count as this video's job
    await t.db.query('DELETE FROM jobs');
    await t.db.query("INSERT INTO jobs (type, payload) VALUES ('fetch_transcript', ?)", [JSON.stringify({ videoId: id + 100 })]);
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    await reconcile();
    expect(await open()).toHaveLength(2);
  });

  test('a pending video with a known caption track is not queued again by a second run or a repeated event', async () => {
    const id = await stuck({ mux_asset_id: 'as_k', mux_playback_id: 'pb_k', mux_track_id: 'tr_k', status: 'ready', transcript_status: 'pending' });
    const asset = { id: 'as_k', status: 'ready', passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb_k', errorMessage: null,
      tracks: [{ id: 'tr_k', type: 'text', status: 'ready', textSource: 'generated_vod' }] };
    t.video.assets.set('as_k', asset);
    await reconcile();                                       // no job existed: this run re-queues it (once)
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    await reconcile();
    await applyAsset(t.db, asset);
    await handleMuxEvent(t.db, { type: 'video.asset.track.ready', data: { id: 'tr_k', asset_id: 'as_k', text_source: 'generated_vod' } });
    expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript'")).toHaveLength(1);
    await handleMuxEvent(t.db, { type: 'video.asset.track.ready', data: { id: 'tr_new', asset_id: 'as_k', text_source: 'generated_vod' } });
    expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript'")).toHaveLength(2);
  });

  test('a ready video with no caption track after 24 hours fails its transcript and is not selected again', async () => {
    const id = await stuck({ mux_asset_id: 'as_old', mux_playback_id: 'pb_old', status: 'ready', transcript_status: 'pending' });
    await t.db.query('UPDATE videos SET created_at = UTC_TIMESTAMP(3) - INTERVAL 25 HOUR, updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    t.video.assets.set('as_old', { id: 'as_old', status: 'ready', passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb_old', errorMessage: null, tracks: [] });
    await reconcile();
    expect(await get(id)).toMatchObject({ status: 'ready', transcript_status: 'failed' });
    await t.db.query('UPDATE videos SET updated_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE WHERE id = ?', [id]);
    t.video.calls.length = 0;
    await reconcile();
    expect(t.video.calls).toHaveLength(0);
  });

  test.each([
    ['Mux no longer has the upload', { mux_upload_id: 'up_m', status: 'uploading' }, 'getUpload', null],
    ['the upload timed out', { mux_upload_id: 'up_m', status: 'uploading' }, 'getUpload', { id: 'up_m', status: 'timed_out', assetId: null, url: null }],
    ['Mux no longer has the asset', { mux_asset_id: 'as_m', status: 'processing' }, 'getAsset', null],
  ])('a video marked as being deleted during the Mux call keeps its marker: %s (FR-VID-01)', async (_label, cols, method, answer) => {
    const id = await stuck(cols);
    t.video.answerNext(method, answer);
    t.video.onCall(method, async () => { await t.db.query("UPDATE videos SET status = 'errored', error_message = ? WHERE id = ?", [DELETING_MESSAGE, id]); });
    await reconcile();
    expect(await get(id)).toMatchObject({ status: 'errored', error_message: DELETING_MESSAGE });
  });

  /** The database as applyAsset sees it when a deletion's first step commits right after its first SELECT. */
  const markedAfterFirstSelect = (id) => {
    let marked = false;
    return {
      transaction: (work) => t.db.transaction(work),
      query: async (sql, params) => {
        const result = await t.db.query(sql, params);
        if (!marked && sql.trimStart().startsWith('SELECT')) {
          marked = true;
          await t.db.query("UPDATE videos SET status = 'errored', error_message = ? WHERE id = ?", [DELETING_MESSAGE, id]);
        }
        return result;
      },
    };
  };
  const eventAsset = (id, status) => ({ id: 'as_r', status, passthrough: String(id), uploadId: null, durationSeconds: 5, playbackId: 'pb_r', errorMessage: status === 'errored' ? 'Bad codec' : null,
    tracks: [{ id: 'tr_r', type: 'text', status: 'ready', textSource: 'generated_vod' }] });

  test.each(['ready', 'errored'])('a %s asset applied while the row is being marked keeps the marker and queues no transcript (FR-VID-01)', async (status) => {
    const id = await stuck({ mux_asset_id: 'as_r', status: 'processing' });
    await applyAsset(markedAfterFirstSelect(id), eventAsset(id, status));
    expect(await get(id)).toMatchObject({ status: 'errored', error_message: DELETING_MESSAGE, transcript_status: 'none', mux_track_id: null });
    expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript'")).toHaveLength(0);
  });

  test('an asset_created event applied while the row is being marked keeps it errored, and still records the asset for the retry (FR-VID-01)', async () => {
    const id = await stuck({ mux_upload_id: 'up_r', status: 'uploading' });
    await handleMuxEvent(markedAfterFirstSelect(id), { type: 'video.upload.asset_created', data: { id: 'up_r', asset_id: 'as_r' } });
    expect(await get(id)).toMatchObject({ status: 'errored', error_message: DELETING_MESSAGE, mux_asset_id: 'as_r' });
  });

  test('one failing Mux call does not stop the others', async () => {
    const a = await stuck({ mux_asset_id: 'as_x', status: 'processing' });
    const b = await stuck({ mux_asset_id: 'as_y', status: 'processing' });
    t.video.failNext('getAsset', new Error('boom'));
    t.video.assets.set('as_y', { id: 'as_y', status: 'ready', passthrough: String(b), uploadId: null, durationSeconds: 1, playbackId: 'pb_y', errorMessage: null, tracks: [] });
    await reconcile();
    expect((await get(a)).status).toBe('processing');
    expect((await get(b)).status).toBe('ready');
  });
});
