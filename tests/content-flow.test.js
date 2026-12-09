import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { extractDocumentHandler } from '../server/handlers/extractDocument.js';
import { fetchTranscriptHandler } from '../server/handlers/fetchTranscript.js';
import { runWorker } from '../server/worker.js';
import { assetReady, trackReady, uploadAssetCreated } from './fixtures/mux-events.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { seedWorld } from './helpers/content.js';

let t, w, leadA, leadB, learner, admin;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });

const webhook = (event) => request(t.app).post('/api/webhooks/mux').set('Content-Type', 'application/json').set('Mux-Signature', 't=1,v1=x').send(JSON.stringify(event));
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nOpen the file\n\n00:00:02.000 --> 00:00:05.000\nClick Verify\n';
const work = () => runWorker({ db: t.db, handlers: {
  fetch_transcript: fetchTranscriptHandler({ video: t.video, fetchFn: vi.fn(async () => ({ ok: true, status: 200, text: async () => VTT })) }),
  extract_document: extractDocumentHandler({ uploadDir: t.config.uploadDir }),
} });

describe('M3 exit: a lead publishes a lesson, and unauthorised playback is refused', () => {
  test('course, lesson, SOP, screenshot, video, transcript, publish, new version, archive', async () => {
    // 1. A lead creates a course and a lesson for their own team.
    const course = (await leadA.post('/api/courses', { teamId: w.teamA.id, title: 'Pre-Setup basics' })).body.course;
    const lesson = (await leadA.post(`/api/courses/${course.id}/lessons`, { title: 'Verify the loan file' })).body.lesson;
    const versionId = lesson.versions[0].id;

    // 2. An SOP goes into an SOP lesson, a screenshot into the video lesson; the worker reads the SOP.
    const sopLesson = (await leadA.post(`/api/courses/${course.id}/lessons`, { title: 'Verify the loan file (SOP)', kind: 'sop' })).body.lesson;
    const sop = await leadA.agent.post(`/api/materials/for-version/${sopLesson.versions[0].id}`).set('X-CSRF-Token', leadA.csrf)
      .field('type', 'sop').attach('file', Buffer.from('# Verify\nOpen the loan file.\n'), { filename: 'verify.md', contentType: 'text/markdown' });
    expect(sop.status).toBe(201);
    const { PNG } = await import('./helpers/files.js');
    const shot = await leadA.agent.post(`/api/materials/for-version/${versionId}`).set('X-CSRF-Token', leadA.csrf)
      .field('type', 'screenshot').field('caption', 'The verify button').field('piiConfirmed', 'true').attach('file', PNG, { filename: 'verify.png', contentType: 'image/png' });
    expect(shot.status).toBe(201);

    // 3. The video goes to Mux; Mux's events arrive; the worker downloads the transcript.
    const created = await leadA.post('/api/videos', { versionId });
    expect(created.status).toBe(201);
    const videoId = created.body.video.id;
    expect((await webhook(uploadAssetCreated('up_1', 'as_1', String(videoId)))).status).toBe(200);
    expect((await webhook(assetReady('as_1', { passthrough: String(videoId), uploadId: 'up_1' }))).status).toBe(200);
    expect((await webhook(trackReady('as_1', 'tr_1'))).status).toBe(200);
    const ran = await work();
    expect(ran.failed).toBe(0);
    const chunks = await t.db.query('SELECT heading_or_page, text FROM material_chunks WHERE material_id = ?', [sop.body.material.id]);
    expect(chunks.length).toBeGreaterThan(0);                                              // the worker extracted the SOP's text
    expect(chunks.map((c) => c.text).join(' ')).toContain('Open the loan file.');

    // 4. Not publishable until the quiz is approved, the transcript is checked and the version is in review.
    expect((await leadA.get(`/api/lessons/${lesson.id}/versions/${versionId}`)).body.version.problems.map((p) => p.code)).toEqual(['transcript_not_checked', 'no_quiz']);
    const questions = [1, 2, 3].map((n) => ({ question: `Step ${n}?`, options: ['Open the file', 'Guess', 'Skip', 'Ask'], correctIndex: 0, explanation: 'The SOP says so.' }));
    expect((await leadA.put(`/api/versions/${versionId}/quiz`, { questions })).status).toBe(200);
    expect((await leadA.post(`/api/versions/${versionId}/quiz/approve`, {})).status).toBe(200);
    expect((await leadA.get(`/api/lessons/${lesson.id}/versions/${versionId}`)).body.version.problems.map((p) => p.code)).toEqual(['transcript_not_checked']);
    const segs = (await leadA.get(`/api/videos/${videoId}/transcript`)).body.segments;
    expect(segs).toHaveLength(2);
    await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [{ id: segs[0].id, text: 'Open the loan file' }], checked: true });
    expect((await leadA.post(`/api/lessons/${lesson.id}/versions/${versionId}/publish`, {})).status).toBe(409);   // not in review yet
    expect((await leadA.post(`/api/lessons/${lesson.id}/versions/${versionId}/submit`, {})).status).toBe(200);
    const published = await leadA.post(`/api/lessons/${lesson.id}/versions/${versionId}/publish`, {});
    expect(published.status).toBe(200);
    expect(published.body.version).toMatchObject({ status: 'published', publishedBy: 'Test User' });

    // 5. Playback: the lead gets signed tokens; everyone else is refused and nothing is signed for them.
    t.video.calls.length = 0;
    const play = await leadA.get(`/api/lessons/${lesson.id}/playback`);
    expect(play.status).toBe(200);
    expect(play.body).toMatchObject({ playbackId: 'pb_as_1', tokens: { playback: expect.any(String), thumbnail: expect.any(String), storyboard: expect.any(String) } });
    expect((await admin.get(`/api/lessons/${lesson.id}/playback`)).status).toBe(200);
    t.video.calls.length = 0;
    expect((await leadB.get(`/api/lessons/${lesson.id}/playback`)).status).toBe(404);     // another team's lead
    expect((await learner.get(`/api/lessons/${lesson.id}/playback`)).status).toBe(403);   // a learner, even a member of the team (until M4)
    expect((await request(t.app).get(`/api/lessons/${lesson.id}/playback`)).status).toBe(401);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
    // nor can they reach the files or the video record: another team's lead gets 404, a learner 403
    for (const [who, expected] of [[leadB, 404], [learner, 403]]) {
      expect((await who.get(`/api/materials/${sop.body.material.id}/download`)).status).toBe(expected);
      expect((await who.get(`/api/videos/${videoId}`)).status).toBe(expected);
    }

    // 6. Editing a published lesson creates a new draft that shares the media; publishing it archives the first.
    const draft = (await leadA.post(`/api/lessons/${lesson.id}/versions`, {})).body.version;
    expect(draft).toMatchObject({ versionNo: 2, status: 'draft' });
    expect(draft.materials).toHaveLength(1);
    expect((await leadA.patch(`/api/lessons/${lesson.id}/versions/${draft.id}`, { title: 'Verify the loan file (updated)' })).status).toBe(200);
    expect((await leadA.post(`/api/versions/${draft.id}/quiz/approve`, {})).status).toBe(200);     // the copied quiz is approved again
    await leadA.post(`/api/lessons/${lesson.id}/versions/${draft.id}/submit`, {});
    expect((await leadA.post(`/api/lessons/${lesson.id}/versions/${draft.id}/publish`, {})).status).toBe(200);
    const after = (await leadA.get(`/api/lessons/${lesson.id}`)).body.lesson;
    expect(after.publishedVersionId).toBe(draft.id);
    expect(after.versions.map((v) => v.status)).toEqual(['published', 'archived']);
    expect(t.video.callsTo('deleteAsset')).toHaveLength(0);                                  // the shared asset was never deleted

    // 7. The audit log recorded the important steps, with no secrets in it.
    const actions = (await t.db.query('SELECT action FROM audit_log')).map((r) => r.action);
    for (const a of ['course.create', 'lesson.create', 'material.upload', 'video.create', 'transcript.edit', 'quiz.update', 'quiz.approve', 'version.submit', 'version.publish', 'version.create']) expect(actions).toContain(a);
    const rows = await t.db.query('SELECT details FROM audit_log');
    const details = JSON.stringify(rows);
    expect(details).not.toMatch(/upload-\d|token|pb_as_1|as_1/);
    for (const { details: text } of rows) {
      expect(text, 'a stored material name').not.toMatch(/[0-9a-f]{32}\.[a-z0-9]{2,5}/i);
      expect(text, 'a URL').not.toContain('://');
      expect(text, 'a token-looking value').not.toMatch(/[A-Za-z0-9_-]{24,}/);
      expect(text, 'a JWT').not.toMatch(/eyJ[A-Za-z0-9_-]+\./);
    }
  });
});
