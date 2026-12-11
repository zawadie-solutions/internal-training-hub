import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';
import { createUser } from './helpers/accounts.js';
import { materialsDir } from '../server/storage.js';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';

let t, w, admin, leadA, leadB, learner, courseA, lessonId, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  ({ lessonId, versionId } = await createLesson(t.db, courseA, 'Verify the file'));
  t.video.calls.length = 0;
});

const q = (sql, params) => t.db.query(sql, params);
const url = (v = versionId, tail = '') => `/api/lessons/${lessonId}/versions/${v}${tail}`;
const addVideo = async (vid, over = {}) => {
  const cols = { status: 'ready', mux_asset_id: `as_${vid}`, mux_playback_id: `pb_${vid}`, mux_track_id: `tr_${vid}`, transcript_status: 'ready', transcript_checked_at: new Date(), duration_seconds: 60, ...over };
  const names = Object.keys(cols);
  const row = await q(`INSERT INTO videos (lesson_version_id, ${names.join(', ')}) VALUES (?, ${names.map(() => '?').join(', ')})`, [vid, ...Object.values(cols)]);
  await q("INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) VALUES (?, 1, 0, 1000, 'Hello')", [row.insertId]);
  return row.insertId;
};
const addSop = async (vid, name = `${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}.txt`, over = {}) => {
  const row = await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'sop.txt', 'text/plain', 1, 1, ?)", [vid, name, over.status ?? 'ready']);
  await q("INSERT INTO material_chunks (material_id, position, text) VALUES (?, 1, 'step one')", [row.insertId]);
  return row.insertId;
};
const status = async (v = versionId) => (await q('SELECT status FROM lesson_versions WHERE id = ?', [v]))[0].status;
const lesson = async () => (await q('SELECT published_version_id FROM lessons WHERE id = ?', [lessonId]))[0];
const publishable = async () => { await addVideo(versionId); await approveQuiz(t.db, versionId); await leadA.post(url(versionId, '/submit'), {}); };

describe('FR-PUB-01: states', () => {
  test('a version is read with its video, materials and the problems that block publishing', async () => {
    const res = await leadA.get(url());
    expect(res.status).toBe(200);
    expect(res.body.version).toMatchObject({ id: versionId, lessonId, versionNo: 1, title: 'Verify the file', status: 'draft', video: null, materials: [] });
    expect(res.body.version.problems.map((p) => p.code)).toEqual(['no_content', 'no_quiz']);
    await addVideo(versionId);
    await addSop(versionId);
    await approveQuiz(t.db, versionId);
    const full = (await leadA.get(url())).body.version;
    expect(full.video).toMatchObject({ status: 'ready', transcriptChecked: true });
    expect(full.materials).toHaveLength(1);
    expect(full.problems).toEqual([]);
    expect(JSON.stringify(full)).not.toMatch(/as_|pb_|tr_|stored/);
  });

  test('draft goes to in review and back, and cannot be changed while in review', async () => {
    expect((await leadA.post(url(versionId, '/submit'), {})).body.version.status).toBe('in_review');
    expect((await leadA.patch(url(), { title: 'No change' })).status).toBe(409);
    expect((await leadA.post(url(versionId, '/submit'), {})).status).toBe(409);
    expect((await leadA.post(url(versionId, '/revert'), {})).body.version.status).toBe('draft');
    expect((await leadA.post(url(versionId, '/revert'), {})).status).toBe(409);
    expect((await q("SELECT action FROM audit_log WHERE action IN ('version.submit','version.revert')")).length).toBeGreaterThanOrEqual(2);
  });

  test('a refused state change says what is needed in plain past tense', async () => {
    const message = async (call) => (await call).body.error;
    expect(await message(leadA.post(url(versionId, '/revert'), {}))).toBe('Only a version that is in review can be returned to draft.');
    expect(await message(leadA.post(url(versionId, '/archive'), {}))).toBe('Only a version that is published can be archived.');
    await leadA.post(url(versionId, '/submit'), {});
    expect(await message(leadA.post(url(versionId, '/submit'), {}))).toBe('Only a version that is draft can be submitted.');
    expect(await message(leadA.post(url(versionId, '/archive'), {}))).toBe('Only a version that is published can be archived.');
  });

  test('title and summary are edited on a draft and cleaned', async () => {
    const res = await leadA.patch(url(), { title: '  New   title ', summary: 'What this covers' });
    expect(res.body.version).toMatchObject({ title: 'New title', summary: 'What this covers' });
    expect((await leadA.patch(url(), { title: '   ' })).status).toBe(400);
    expect((await leadA.patch(url(), { title: 'x'.repeat(201) })).status).toBe(400);
    expect((await leadA.patch(url(), { summary: 'x'.repeat(2001) })).status).toBe(400);
    expect((await leadA.patch(url(), {})).status).toBe(400);
  });

  test('an unrelated version id in the address is not found', async () => {
    const other = await createLesson(t.db, courseA, 'Other');
    expect((await leadA.get(`/api/lessons/${lessonId}/versions/${other.versionId}`)).status).toBe(404);
  });
});

describe('FR-PUB-02: publishing rules', () => {
  test('publishes a version that is in review with a ready video and a checked transcript, recording who and when', async () => {
    await publishable();
    const res = await leadA.post(url(versionId, '/publish'), {});
    expect(res.status).toBe(200);
    expect(res.body.version).toMatchObject({ status: 'published', publishedBy: expect.any(String) });
    expect(res.body.version.publishedAt).toBeTruthy();
    const [row] = await q('SELECT published_by, published_at FROM lesson_versions WHERE id = ?', [versionId]);
    expect(row.published_by).toBe(w.leadA.id);
    expect(row.published_at).not.toBeNull();
    expect((await lesson()).published_version_id).toBe(versionId);
    expect((await q("SELECT actor_id FROM audit_log WHERE action = 'version.publish' AND target_id = ?", [versionId]))[0].actor_id).toBe(w.leadA.id);
  });

  test('only a version that is in review can be published', async () => {
    await addVideo(versionId);
    expect((await leadA.post(url(versionId, '/publish'), {})).status).toBe(409);       // still a draft
    expect(await status()).toBe('draft');
  });

  test.each([
    ['a blank title', async () => { await addVideo(versionId); await q("UPDATE lesson_versions SET title = '' WHERE id = ?", [versionId]); }, 'title'],
    ['neither a video nor an SOP', async () => {}, 'no_content'],
    ['a video that is still processing', async () => addVideo(versionId, { status: 'processing', transcript_status: 'none', transcript_checked_at: null, mux_playback_id: null }), 'video_not_ready'],
    ['a video that errored', async () => addVideo(versionId, { status: 'errored', error_message: 'bad' }), 'video_not_ready'],
    ['a transcript that is not ready', async () => addVideo(versionId, { transcript_status: 'pending', transcript_checked_at: null }), 'transcript_not_ready'],
    ['a transcript that failed', async () => addVideo(versionId, { transcript_status: 'failed', transcript_checked_at: null }), 'transcript_not_ready'],
    ['a transcript nobody has checked', async () => addVideo(versionId, { transcript_checked_at: null }), 'transcript_not_checked'],
  ])('refuses to publish with %s (422 with the list of problems)', async (_name, setup, code) => {
    await setup();
    await leadA.post(url(versionId, '/submit'), {});
    const res = await leadA.post(url(versionId, '/publish'), {});
    expect(res.status).toBe(422);
    expect(res.body.problems.map((p) => p.code)).toContain(code);
    expect(res.body.problems[0].message).toEqual(expect.any(String));
    expect(await status()).toBe('in_review');
    expect((await lesson()).published_version_id).toBeNull();
  });

  test('the publish audit entry records the version it replaced (null for a first publication)', async () => {
    await publishable();
    await leadA.post(url(versionId, '/publish'), {});
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    await approveQuiz(t.db, draftId);                     // the copied quiz is approved again (Q4)
    await leadA.post(url(draftId, '/submit'), {});
    expect((await leadA.post(url(draftId, '/publish'), {})).status).toBe(200);
    const details = async (id) => JSON.parse((await q("SELECT details FROM audit_log WHERE action = 'version.publish' AND target_id = ?", [id]))[0].details);
    expect(await details(versionId)).toEqual({ lessonId, replaced: null });
    expect(await details(draftId)).toEqual({ lessonId, replaced: versionId });
    expect(await status(versionId)).toBe('archived');
  });

  test('publishedBy is null when the person who published has been deleted', async () => {
    const other = await createUser(t.db, { role: 'admin', name: 'Gone Admin' });
    const gone = await signedIn(t.app, other.email);
    await publishable();
    expect((await gone.post(url(versionId, '/publish'), {})).status).toBe(200);
    await q('DELETE FROM users WHERE id = ?', [other.id]);
    const res = await leadA.get(url());
    expect(res.status).toBe(200);
    expect(res.body.version).toMatchObject({ status: 'published', publishedBy: null });
  });

  test('a document alone does not make a video lesson publishable, but it does make an SOP lesson publishable (R1)', async () => {
    await addSop(versionId);
    await approveQuiz(t.db, versionId);
    await leadA.post(url(versionId, '/submit'), {});
    expect((await leadA.post(url(versionId, '/publish'), {})).status).toBe(422);
    await q("UPDATE lessons SET kind = 'sop' WHERE id = ?", [lessonId]);
    expect((await leadA.post(url(versionId, '/publish'), {})).status).toBe(200);
  });

  test('a lead may publish their own lesson, and an admin may publish any', async () => {
    await publishable();
    expect((await admin.post(url(versionId, '/publish'), {})).status).toBe(200);
  });
});

describe('FR-PUB-01: editing a published lesson creates a new draft', () => {
  const publishFirst = async () => { await addVideo(versionId); await addSop(versionId, `${'a'.repeat(32)}.txt`); await approveQuiz(t.db, versionId); await leadA.post(url(versionId, '/submit'), {}); await leadA.post(url(versionId, '/publish'), {}); };

  test('the new draft copies the title, summary, video (same Mux asset), materials (same files) and their text', async () => {
    await q("UPDATE lesson_versions SET summary = 'About it' WHERE id = ?", [versionId]);
    await publishFirst();
    const res = await leadA.post(`/api/lessons/${lessonId}/versions`, {});
    expect(res.status).toBe(201);
    const draft = res.body.version;
    expect(draft).toMatchObject({ lessonId, versionNo: 2, title: 'Verify the file', summary: 'About it', status: 'draft' });
    expect(draft.video).toMatchObject({ status: 'ready', transcriptChecked: true });
    expect(draft.materials).toHaveLength(1);
    const [original] = await q('SELECT mux_asset_id, mux_playback_id FROM videos WHERE lesson_version_id = ?', [versionId]);
    const [copy] = await q('SELECT id, mux_asset_id, mux_playback_id FROM videos WHERE lesson_version_id = ?', [draft.id]);
    expect(copy).toMatchObject({ mux_asset_id: original.mux_asset_id, mux_playback_id: original.mux_playback_id });
    expect(await q('SELECT 1 FROM transcript_segments WHERE video_id = ?', [copy.id])).toHaveLength(1);
    const [m1] = await q('SELECT id, stored_name FROM materials WHERE lesson_version_id = ?', [versionId]);
    const [m2] = await q('SELECT id, stored_name FROM materials WHERE lesson_version_id = ?', [draft.id]);
    expect(m2.stored_name).toBe(m1.stored_name);
    expect(await q('SELECT 1 FROM material_chunks WHERE material_id = ?', [m2.id])).toHaveLength(1);
    expect(t.video.calls.filter((c) => c.name !== 'transcriptUrl')).toHaveLength(0);       // no Mux call: the asset is shared
    expect(await status(versionId)).toBe('published');                                       // learners keep seeing the published version
    expect((await lesson()).published_version_id).toBe(versionId);
  });

  test('the new draft keeps both transcript_checked_at and transcript_edited_at, so a late transcript download cannot overwrite it', async () => {
    const edited = new Date('2026-12-01T10:00:00.000Z');
    const checked = new Date('2026-12-01T10:05:00.000Z');
    await addVideo(versionId, { transcript_edited_at: edited, transcript_checked_at: checked });
    await approveQuiz(t.db, versionId);
    await leadA.post(url(versionId, '/submit'), {});
    expect((await leadA.post(url(versionId, '/publish'), {})).status).toBe(200);
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    const [copy] = await q('SELECT transcript_checked_at, transcript_edited_at FROM videos WHERE lesson_version_id = ?', [draftId]);
    expect(new Date(copy.transcript_edited_at).getTime()).toBe(edited.getTime());
    expect(new Date(copy.transcript_checked_at).getTime()).toBe(checked.getTime());
  });

  test('only one open version at a time, and only a lesson with something to edit', async () => {
    await publishFirst();
    expect((await leadA.post(`/api/lessons/${lessonId}/versions`, {})).status).toBe(201);
    const again = await leadA.post(`/api/lessons/${lessonId}/versions`, {});
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already has a draft/i);
  });

  test('the one-open-version rule also holds while the open version is in review', async () => {
    await publishFirst();
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect((await leadA.post(url(draftId, '/submit'), {})).status).toBe(200);
    const again = await leadA.post(`/api/lessons/${lessonId}/versions`, {});
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already has a draft or a version in review/i);
    expect(await q('SELECT 1 FROM lesson_versions WHERE lesson_id = ?', [lessonId])).toHaveLength(2);
  });

  test('publishing the new draft archives the old version and moves the published pointer', async () => {
    await publishFirst();
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    await approveQuiz(t.db, draftId);                     // the copied quiz is approved again (Q4)
    await leadA.post(url(draftId, '/submit'), {});
    expect((await leadA.post(url(draftId, '/publish'), {})).status).toBe(200);
    expect(await status(versionId)).toBe('archived');
    expect(await status(draftId)).toBe('published');
    expect((await lesson()).published_version_id).toBe(draftId);
    expect((await q("SELECT 1 FROM lesson_versions WHERE lesson_id = ? AND status = 'published'", [lessonId]))).toHaveLength(1);
  });

  test('the transcript of the published version can be corrected without a new draft (domain rule)', async () => {
    await publishFirst();
    const videoRow = (await q('SELECT id FROM videos WHERE lesson_version_id = ?', [versionId]))[0];
    const seg = (await q('SELECT id FROM transcript_segments WHERE video_id = ?', [videoRow.id]))[0];
    const res = await leadA.put(`/api/videos/${videoRow.id}/transcript`, { segments: [{ id: seg.id, text: 'Corrected' }] });
    expect(res.status).toBe(200);
    expect((await q('SELECT COUNT(*) AS n FROM lesson_versions WHERE lesson_id = ?', [lessonId]))[0].n).toBe(1);
  });
});

describe('archive', () => {
  test('archiving the published version takes the lesson off the published pointer', async () => {
    await publishable();
    await leadA.post(url(versionId, '/publish'), {});
    const res = await leadA.post(url(versionId, '/archive'), {});
    expect(res.status).toBe(200);
    expect(res.body.version.status).toBe('archived');
    expect((await lesson()).published_version_id).toBeNull();
    expect((await leadA.post(url(versionId, '/archive'), {})).status).toBe(409);
    expect((await q("SELECT 1 FROM audit_log WHERE action = 'version.archive'")).length).toBeGreaterThan(0);
  });

  test('only a published version can be archived', async () => {
    expect((await leadA.post(url(versionId, '/archive'), {})).status).toBe(409);
  });
});

describe('deleting a draft (spec section 8: never delete what another version uses)', () => {
  const secondVersion = async () => {
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    return (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
  };

  test('needs confirmation, and the first and only version cannot be deleted', async () => {
    expect((await leadA.delete(url(), { confirm: true })).status).toBe(409);
    expect((await leadA.delete(url(), {})).status).toBe(400);
  });

  test('deleting a draft that shares its video and files with the published version keeps them', async () => {
    await addVideo(versionId);
    await addSop(versionId, `${'b'.repeat(32)}.txt`);
    const draftId = await secondVersion();
    expect((await leadA.delete(url(draftId), { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);
    expect(await q('SELECT 1 FROM videos WHERE lesson_version_id = ?', [versionId])).toHaveLength(1);
    expect(await q('SELECT 1 FROM materials WHERE lesson_version_id = ?', [versionId])).toHaveLength(1);
    expect(await q('SELECT 1 FROM lesson_versions WHERE id = ?', [draftId])).toHaveLength(0);
    expect((await q("SELECT 1 FROM audit_log WHERE action = 'version.delete' AND target_id = ?", [draftId])).length).toBe(1);
  });

  test('deleting a draft with its own new video deletes that Mux asset, after confirmation', async () => {
    const draftId = await secondVersion();
    await addVideo(draftId, { mux_asset_id: 'as_own', mux_playback_id: 'pb_own' });
    expect((await leadA.delete(url(draftId), { confirm: true })).status).toBe(204);
    expect(t.video.callsTo('deleteAsset')[0].args).toEqual(['as_own']);
  });

  test('a version cannot be deleted once it is in review (an archived one can: see delete-version.test.js)', async () => {
    const draftId = await secondVersion();
    await leadA.post(url(draftId, '/submit'), {});
    const res = await leadA.delete(url(draftId), { confirm: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Only a draft or an archived version can be deleted.');
  });

  test('if Mux refuses to delete the asset, the version is kept', async () => {
    const { VideoServiceError } = await import('../server/video/mux.js');
    const draftId = await secondVersion();
    await addVideo(draftId, { mux_asset_id: 'as_own2' });
    t.video.failNext('deleteAsset', new VideoServiceError(502, 'The video service could not be reached. Try again shortly.'));
    expect((await leadA.delete(url(draftId), { confirm: true })).status).toBe(502);
    expect(await q('SELECT 1 FROM lesson_versions WHERE id = ?', [draftId])).toHaveLength(1);
  });
});

describe('deleting a draft: stored files and version ids from another lesson', () => {
  test('a stored file used only by the deleted draft is removed from disk, a shared one stays', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const shared = `${'1'.repeat(32)}.txt`;
    const own = `${'2'.repeat(32)}.txt`;
    for (const name of [shared, own]) await writeFile(path.join(dir, name), 'text');
    await addSop(versionId, shared);
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    await addSop(draftId, own);
    expect((await leadA.delete(url(draftId), { confirm: true })).status).toBe(204);
    await expect(access(path.join(dir, own))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(path.join(dir, shared))).resolves.toBeUndefined();
  });

  test('every mutating version endpoint answers 404 for a version of another lesson, and changes nothing', async () => {
    const other = await createLesson(t.db, courseA, 'Another lesson');
    const wrong = url(other.versionId);
    const calls = [['patch', wrong, { title: 'x' }], ['post', `${wrong}/submit`, {}], ['post', `${wrong}/revert`, {}], ['post', `${wrong}/publish`, {}],
      ['post', `${wrong}/archive`, {}], ['delete', wrong, { confirm: true }]];
    for (const [method, path_, body] of calls) expect((await leadA[method](path_, body)).status, `${method} ${path_}`).toBe(404);
    expect(await status(other.versionId)).toBe('draft');
    expect((await q('SELECT title FROM lesson_versions WHERE id = ?', [other.versionId]))[0].title).toBe('Another lesson');
  });
});

describe('who may do what (spec section 4)', () => {
  test('another team gets 404 on every endpoint, a learner 403, anonymous 401, and nothing changes', async () => {
    await publishable();
    const calls = [['get', url()], ['post', `/api/lessons/${lessonId}/versions`, {}], ['patch', url(), { title: 'x' }], ['post', url(versionId, '/submit'), {}],
      ['post', url(versionId, '/revert'), {}], ['post', url(versionId, '/publish'), {}], ['post', url(versionId, '/archive'), {}], ['delete', url(), { confirm: true }]];
    for (const [method, path, body] of calls) {
      const other = method === 'get' ? await leadB.get(path) : await leadB[method](path, body);
      expect(other.status, `leadB ${method} ${path}`).toBe(404);
      const learned = method === 'get' ? await learner.get(path) : await learner[method](path, body);
      expect(learned.status, `learner ${method} ${path}`).toBe(403);
      expect((await request(t.app)[method](path).send(body ?? {})).status, `anonymous ${method} ${path}`).toBe(401);
    }
    expect(await status()).toBe('in_review');
  });

  test('a change without the CSRF token is refused', async () => {
    expect((await leadA.agent.post(url(versionId, '/submit')).send({})).status).toBe(403);
  });
});
