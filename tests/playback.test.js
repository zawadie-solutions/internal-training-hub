import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { fakeVideo } from './helpers/fakeVideo.js';

let t, w, admin, leadA, leadB, learner, lessonId, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  ({ lessonId, versionId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id)));
  t.video.calls.length = 0;
});

const q = (sql, params) => t.db.query(sql, params);
const readyVideo = (vid, playback = 'pb_1', duration = 125.5) =>
  q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', ?)", [vid, `as_${playback}`, playback, duration]);
const playback = (client, query = '') => client.get(`/api/lessons/${lessonId}/playback${query}`);

describe('GET /api/lessons/:id/playback (spec section 8)', () => {
  test('a lead gets the playback ID and three signed tokens, never cached', async () => {
    await readyVideo(versionId);
    const res = await playback(leadA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ versionId, playbackId: 'pb_1', durationSeconds: 125.5, tokens: { playback: 'v-pb_1', thumbnail: 't-pb_1', storyboard: 's-pb_1' } });
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(t.video.callsTo('signPlayback')[0].args).toEqual(['pb_1', 125.5]);
  });

  test('another team gets 404, a learner 403, anonymous 401, and no token is signed for any of them', async () => {
    await readyVideo(versionId);
    expect((await playback(leadB)).status).toBe(404);
    expect((await playback(learner)).status).toBe(403);
    expect((await request(t.app).get(`/api/lessons/${lessonId}/playback`)).status).toBe(401);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    expect((await playback(admin)).status).toBe(200);
  });

  test('a lesson id that does not exist is 404 for a lead too', async () => {
    expect((await leadA.get('/api/lessons/999999/playback')).status).toBe(404);
    expect((await leadA.get('/api/lessons/abc/playback')).status).toBe(404);
  });

  test('without versionId it picks the published version, then the open draft, then the latest', async () => {
    await readyVideo(versionId, 'pb_old');
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    const draft = await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'Draft')", [lessonId]);
    await readyVideo(draft.insertId, 'pb_draft');
    expect((await playback(leadA)).body.playbackId).toBe('pb_old');
    await q('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [lessonId]);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [versionId]);
    expect((await playback(leadA)).body.playbackId).toBe('pb_draft');
  });

  test('a lead can preview a chosen version of their own lesson, but not one from another lesson', async () => {
    await readyVideo(versionId, 'pb_a');
    const other = await createLesson(t.db, await createCourse(t.db, w.teamA.id), 'Other');
    await readyVideo(other.versionId, 'pb_other');
    expect((await playback(leadA, `?versionId=${versionId}`)).body.playbackId).toBe('pb_a');
    expect((await playback(leadA, `?versionId=${other.versionId}`)).status).toBe(404);
    expect((await playback(leadA, '?versionId=abc')).status).toBe(404);
  });

  test('a version with no video, or a video that is not ready, answers 409', async () => {
    expect((await playback(leadA)).status).toBe(409);
    await q("INSERT INTO videos (lesson_version_id, status) VALUES (?, 'processing')", [versionId]);
    const res = await playback(leadA);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/not ready/i);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });

  test('answers 503 when Mux is not set up', async () => {
    const off = await createTestApp({}, { video: fakeVideo({ available: false }) });
    const world = await seedWorld(off.db);
    const lesson = await createLesson(off.db, await createCourse(off.db, world.teamA.id));
    const lead = await signedIn(off.app, world.leadA.email);
    const res = await lead.get(`/api/lessons/${lesson.lessonId}/playback`);
    expect(res.status).toBe(503);
    await off.drop();
  });

  test('tokens and playback IDs are never logged', async () => {
    await readyVideo(versionId, 'pb_logged');
    const spies = ['log', 'error', 'warn', 'info'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    await playback(leadA);
    t.video.failNext('signPlayback', Object.assign(new Error('signing failed for pb_logged v-pb_logged'), { status: 500 }));
    await playback(leadA);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    spies.forEach((s) => s.mockRestore());
    expect(logged).not.toContain('v-pb_logged');
    expect(logged).not.toContain('pb_logged');
  });
});
