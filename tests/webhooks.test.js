import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { assetErrored, assetReady, trackReady, uploadAssetCreated } from './fixtures/mux-events.js';
import { createTestApp } from './helpers/app.js';
import { fakeVideo } from './helpers/fakeVideo.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, versionId, videoId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const course = await createCourse(t.db, w.teamA.id);
  ({ versionId } = await createLesson(t.db, course));
});
afterAll(async () => { await t?.drop(); });

beforeEach(async () => {
  await t.db.query('DELETE FROM videos');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM webhook_events');
  const result = await t.db.query("INSERT INTO videos (lesson_version_id, mux_upload_id, status) VALUES (?, 'up_1', 'uploading')", [versionId]);
  videoId = result.insertId;
});

const post = (event) => request(t.app).post('/api/webhooks/mux').set('Content-Type', 'application/json').set('Mux-Signature', 't=1,v1=x').send(JSON.stringify(event));
const video = async () => (await t.db.query('SELECT * FROM videos WHERE id = ?', [videoId]))[0];
const jobs = async () => (await t.db.query("SELECT type, payload FROM jobs ORDER BY id")).map((j) => ({ type: j.type, payload: typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload }));

describe('POST /api/webhooks/mux (spec section 8)', () => {
  test('refuses a bad signature with 400 and changes nothing', async () => {
    t.video.failNext('verifyWebhook', new Error('bad signature'));
    const res = await post(uploadAssetCreated('up_1', 'as_1', String(videoId)));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid signature.' });
    expect((await video()).status).toBe('uploading');
    expect(await t.db.query('SELECT 1 FROM webhook_events')).toHaveLength(0);
  });

  test('an event without an id is answered 200 and ignored: nothing is stored or processed', async () => {
    const event = uploadAssetCreated('up_1', 'as_1', String(videoId));
    delete event.id;
    const res = await post(event);
    expect(res.status).toBe(200);
    expect(await t.db.query('SELECT 1 FROM webhook_events')).toHaveLength(0);
    expect((await video()).status).toBe('uploading');
    expect((await video()).mux_asset_id).toBeNull();
  });

  test('any error thrown while verifying, not only a signature error, is answered 400', async () => {
    const odd = Object.assign(new Error('socket hang up'), { status: 500, publicMessage: 'x' });
    t.video.failNext('verifyWebhook', odd);
    const res = await post(uploadAssetCreated('up_1', 'as_1', String(videoId)));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid signature.' });
  });

  test('needs no session and no CSRF token, and answers 503 when Mux is not set up', async () => {
    const off = await createTestApp({}, { video: fakeVideo({ available: false }) });
    const res = await request(off.app).post('/api/webhooks/mux').set('Content-Type', 'application/json').send('{}');
    expect(res.status).toBe(503);
    await off.drop();
  });

  test('upload.asset_created links the asset and moves the video to processing', async () => {
    const res = await post(uploadAssetCreated('up_1', 'as_1', String(videoId)));
    expect(res.status).toBe(200);
    expect(await video()).toMatchObject({ mux_asset_id: 'as_1', status: 'processing' });
  });

  test('asset.ready stores the signed playback ID and duration and marks the video ready', async () => {
    const res = await post(assetReady('as_1', { passthrough: String(videoId), uploadId: 'up_1' }));
    expect(res.status).toBe(200);
    expect(await video()).toMatchObject({ mux_asset_id: 'as_1', mux_playback_id: 'pb_as_1', status: 'ready', transcript_status: 'pending' });
    expect(Number((await video()).duration_seconds)).toBeCloseTo(61.5);
    expect(await jobs()).toEqual([]);   // captions are still being generated
  });

  test('asset.ready works even if the asset_created event never arrived or came later', async () => {
    await post(assetReady('as_9', { passthrough: String(videoId) }));
    expect(await video()).toMatchObject({ mux_asset_id: 'as_9', status: 'ready' });
    await post(uploadAssetCreated('up_1', 'as_9', String(videoId)));
    expect((await video()).status).toBe('ready');          // an earlier state never overwrites a later one
  });

  test('track.ready records the caption track and queues the transcript download', async () => {
    await post(assetReady('as_1', { passthrough: String(videoId) }));
    const res = await post(trackReady('as_1', 'tr_1'));
    expect(res.status).toBe(200);
    expect(await video()).toMatchObject({ mux_track_id: 'tr_1', transcript_status: 'pending' });
    expect(await jobs()).toEqual([{ type: 'fetch_transcript', payload: { videoId } }]);
  });

  test('asset.ready with the caption track already ready queues the download at once', async () => {
    await post(assetReady('as_1', { passthrough: String(videoId), track: { id: 'tr_7', status: 'ready' } }));
    expect(await video()).toMatchObject({ mux_track_id: 'tr_7' });
    expect(await jobs()).toEqual([{ type: 'fetch_transcript', payload: { videoId } }]);
  });

  test('asset.errored marks the video errored with Mux\'s message', async () => {
    await post(assetErrored('as_1', String(videoId), ['Invalid input file']));
    expect(await video()).toMatchObject({ status: 'errored', error_message: 'Invalid input file' });
  });

  test('a repeated event is harmless: the second delivery changes nothing and queues nothing more', async () => {
    const event = trackReady('as_1', 'tr_1');
    await post(assetReady('as_1', { passthrough: String(videoId) }));
    expect((await post(event)).status).toBe(200);
    expect((await post(event)).status).toBe(200);
    expect(await jobs()).toHaveLength(1);
    expect(await t.db.query("SELECT 1 FROM webhook_events WHERE event_id = ?", [event.id])).toHaveLength(1);
  });

  test('an event for a video the app does not know, or of another type, is stored and ignored with 200', async () => {
    expect((await post(assetReady('as_zzz', { passthrough: '999999' }))).status).toBe(200);
    expect((await post({ type: 'video.asset.deleted', id: 'evt_other', data: { id: 'as_1' } })).status).toBe(200);
    expect((await video()).status).toBe('uploading');
  });

  test('when handling fails the answer is 500 and the event ID is not kept, so Mux\'s retry works', async () => {
    // db.transaction runs on its own connection, so t.db.query cannot be overridden; a malformed payload makes the handler throw instead.
    const broken = assetReady('as_1', { passthrough: String(videoId) });
    broken.data.tracks = 'broken';
    expect((await post(broken)).status).toBe(500);
    expect(await t.db.query('SELECT 1 FROM webhook_events')).toHaveLength(0);
    expect((await video()).status).toBe('uploading');
    expect((await post(assetReady('as_1', { passthrough: String(videoId) }))).status).toBe(200);
    expect((await video()).status).toBe('ready');
  });

  test('the body is read raw: JSON that is signed as sent is parsed from those exact bytes', async () => {
    const event = uploadAssetCreated('up_1', 'as_1', String(videoId));
    await post(event);
    const raw = t.video.callsTo('verifyWebhook').at(-1).args[0];
    expect(Buffer.isBuffer(raw)).toBe(true);
    expect(raw.toString('utf8')).toBe(JSON.stringify(event));
  });
});
