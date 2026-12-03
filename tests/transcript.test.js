import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { fetchTranscriptHandler } from '../server/handlers/fetchTranscript.js';
import { enqueue, MAX_RETRIES } from '../server/jobs.js';
import { runWorker } from '../server/worker.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nOpen the file\n\n00:00:02.000 --> 00:00:05.000\nClick Verify\n';
let t, w, leadA, leadB, learner, versionId, videoId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const course = await createCourse(t.db, w.teamA.id);
  [leadA, leadB, learner] = await Promise.all([w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
  t.versions = { course };
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons'); // cascades to versions, videos, segments
  ({ versionId } = await createLesson(t.db, t.versions.course));
  const row = await t.db.query("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, mux_track_id, status, transcript_status) VALUES (?, 'as_1', 'pb_1', 'tr_1', 'ready', 'pending')", [versionId]);
  videoId = row.insertId;
  t.video.calls.length = 0;
});

const okFetch = (text = VTT) => vi.fn(async () => ({ ok: true, status: 200, text: async () => text }));
const run = (fetchFn, attempt = 1) => fetchTranscriptHandler({ video: t.video, fetchFn })({ videoId }, { db: t.db, attempt });
const segments = () => t.db.query('SELECT id, position, start_ms, end_ms, text FROM transcript_segments WHERE video_id = ? ORDER BY position', [videoId]);
const state = async () => (await t.db.query('SELECT transcript_status, transcript_checked_at FROM videos WHERE id = ?', [videoId]))[0];

describe('fetch_transcript job (FR-DOC-03)', () => {
  test('downloads the signed caption file and stores timed segments', async () => {
    const fetchFn = okFetch();
    await run(fetchFn);
    expect(t.video.callsTo('transcriptUrl')[0].args).toEqual(['pb_1', 'tr_1']);
    expect(fetchFn).toHaveBeenCalledWith('https://stream.example/pb_1/text/tr_1.vtt?token=x', { signal: expect.any(AbortSignal) });
    expect((await segments()).map((s) => [s.position, s.start_ms, s.end_ms, s.text])).toEqual([[1, 0, 2000, 'Open the file'], [2, 2000, 5000, 'Click Verify']]);
    expect((await state()).transcript_status).toBe('ready');
  });

  test('running it again replaces the segments instead of doubling them', async () => {
    await run(okFetch());
    await run(okFetch());
    expect(await segments()).toHaveLength(2);
  });

  test('never overwrites a transcript the lead has already checked or corrected', async () => {
    await run(okFetch());
    await t.db.query("UPDATE transcript_segments SET text = 'Open the loan file' WHERE video_id = ? AND position = 1", [videoId]);
    await t.db.query("UPDATE videos SET transcript_checked_at = UTC_TIMESTAMP(3) WHERE id = ?", [videoId]);
    await run(okFetch('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSomething else\n'));
    expect((await segments())[0].text).toBe('Open the loan file');
  });

  test('a failed download throws so the worker retries, and the status stays pending until the last try', async () => {
    const bad = vi.fn(async () => ({ ok: false, status: 503, text: async () => '' }));
    await expect(run(bad, 1)).rejects.toThrow(/503/);
    expect((await state()).transcript_status).toBe('pending');
    await expect(run(bad, MAX_RETRIES + 1)).rejects.toThrow(/503/);
    expect((await state()).transcript_status).toBe('failed');
  });

  test('a duplicate job that exhausts its retries cannot flip a ready transcript to failed', async () => {
    await run(okFetch());
    expect((await state()).transcript_status).toBe('ready');
    await t.db.query("UPDATE videos SET transcript_checked_at = NULL WHERE id = ?", [videoId]);
    const bad = vi.fn(async () => ({ ok: false, status: 503, text: async () => '' }));
    await expect(run(bad, MAX_RETRIES + 1)).rejects.toThrow(/503/);
    expect((await state()).transcript_status).toBe('ready');
  });

  test('a stuck pending or failed status is repaired to ready when the transcript was edited or checked meanwhile', async () => {
    await run(okFetch());
    for (const status of ['pending', 'failed']) {
      await t.db.query("UPDATE videos SET transcript_status = ?, transcript_edited_at = UTC_TIMESTAMP(3), transcript_checked_at = NULL WHERE id = ?", [status, videoId]);
      await run(okFetch('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSomething else\n'));
      expect((await state()).transcript_status, `edited, was ${status}`).toBe('ready');
      expect((await segments()).map((s) => s.text)).toEqual(['Open the file', 'Click Verify']);
    }
    await t.db.query("UPDATE videos SET transcript_status = 'failed', transcript_edited_at = NULL, transcript_checked_at = UTC_TIMESTAMP(3) WHERE id = ?", [videoId]);
    await run(okFetch());
    expect((await state()).transcript_status).toBe('ready');
  });

  test('the error message, the stored job error and the log name no token or URL', async () => {
    const bad = vi.fn(async () => { throw new Error('fetch failed for https://stream.example/pb/text/tr.vtt?token=SECRET'); });
    const error = await run(bad).catch((e) => e);
    expect(error.message).not.toMatch(/SECRET|stream\.example/);
    await t.db.query('DELETE FROM jobs');
    await enqueue(t.db, 'fetch_transcript', { videoId });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runWorker({ db: t.db, handlers: { fetch_transcript: fetchTranscriptHandler({ video: t.video, fetchFn: bad }) } });
    const [job] = await t.db.query("SELECT last_error FROM jobs WHERE type = 'fetch_transcript'");
    expect(job.last_error).toMatch(/fetch failed/);
    expect(job.last_error).not.toMatch(/SECRET|stream\.example/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/SECRET|stream\.example/);
    log.mockRestore();
  });

  test('unchecking is refused on a version that is not a draft (409), checking and corrections stay allowed', async () => {
    await run(okFetch());
    await t.db.query("UPDATE videos SET transcript_checked_at = UTC_TIMESTAMP(3) WHERE id = ?", [videoId]);
    for (const status of ['in_review', 'published', 'archived']) {
      await t.db.query('UPDATE lesson_versions SET status = ? WHERE id = ?', [status, versionId]);
      const res = await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [], checked: false });
      expect(res.status, status).toBe(409);
      expect(res.body.error).toMatch(/draft/i);
      expect((await state()).transcript_checked_at, status).not.toBeNull();
    }
    await t.db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    expect((await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [], checked: true })).status).toBe(200);
    await t.db.query("UPDATE lesson_versions SET status = 'draft' WHERE id = ?", [versionId]);
    expect((await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [], checked: false })).status).toBe(200);
    expect((await state()).transcript_checked_at).toBeNull();
  });

  test('the download has a timeout signal', async () => {
    const fetchFn = okFetch();
    await run(fetchFn);
    expect(fetchFn.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  test('a correction made without ticking checked survives a later fetch', async () => {
    await run(okFetch());
    await t.db.query("UPDATE videos SET transcript_status = 'ready' WHERE id = ?", [videoId]);
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    expect((await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [{ id: before[0].id, text: 'Open the loan file' }] })).status).toBe(200);
    expect((await state()).transcript_checked_at).toBeNull();
    await run(okFetch('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSomething else\n'));
    expect((await segments()).map((s) => s.text)).toEqual(['Open the loan file', 'Click Verify']);
  });

  test('a correction made while a download is in flight survives it', async () => {
    await run(okFetch());
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slow = vi.fn(async () => { await gate; return { ok: true, status: 200, text: async () => 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSomething else\n' }; });
    const running = run(slow);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    expect((await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [{ id: before[0].id, text: 'Open the loan file' }] })).status).toBe(200);
    release();
    await running;
    expect((await segments()).map((s) => s.text)).toEqual(['Open the loan file', 'Click Verify']);
  });

  test('does nothing for a video that no longer exists or has no caption track yet', async () => {
    await t.db.query('UPDATE videos SET mux_track_id = NULL WHERE id = ?', [videoId]);
    await expect(run(okFetch())).rejects.toThrow(/caption track/i);
    await expect(fetchTranscriptHandler({ video: t.video, fetchFn: okFetch() })({ videoId: 999999 }, { db: t.db, attempt: 1 })).resolves.toBeUndefined();
  });
});

describe('transcript endpoints (FR-DOC-03, spec section 4)', () => {
  beforeEach(async () => { await run(okFetch()); });

  test('a lead reads the transcript with its status', async () => {
    const res = await leadA.get(`/api/videos/${videoId}/transcript`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ready', checked: false });
    expect(res.body.segments.map((s) => [s.startMs, s.endMs, s.text])).toEqual([[0, 2000, 'Open the file'], [2000, 5000, 'Click Verify']]);
  });

  test('a lead corrects text and marks the transcript checked; times and count cannot change', async () => {
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    const res = await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [{ id: before[0].id, text: '  Open the loan file  ' }], checked: true });
    expect(res.status).toBe(200);
    expect(res.body.checked).toBe(true);
    expect(res.body.segments[0]).toMatchObject({ text: 'Open the loan file', startMs: 0, endMs: 2000 });
    expect(res.body.segments).toHaveLength(2);
    expect((await t.db.query("SELECT details FROM audit_log WHERE action = 'transcript.edit'")).length).toBeGreaterThan(0);
    const cleared = await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [], checked: false });
    expect(cleared.body.checked).toBe(false);
  });

  test('works on a published version without creating a new draft (domain rule)', async () => {
    await t.db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    const res = await leadA.put(`/api/videos/${videoId}/transcript`, { segments: [{ id: before[1].id, text: 'Click Verify Loan' }] });
    expect(res.status).toBe(200);
    expect(res.body.segments[1].text).toBe('Click Verify Loan');
    expect(await t.db.query('SELECT 1 FROM lesson_versions WHERE lesson_id = (SELECT lesson_id FROM lesson_versions WHERE id = ?)', [versionId])).toHaveLength(1);
  });

  test('refuses empty or oversized text, repeated or foreign segment ids, and a transcript that is not ready', async () => {
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    const put = (segs) => leadA.put(`/api/videos/${videoId}/transcript`, { segments: segs });
    expect((await put([{ id: before[0].id, text: '   ' }])).status).toBe(400);
    expect((await put([{ id: before[0].id, text: 'x'.repeat(2001) }])).status).toBe(400);
    expect((await put([{ id: before[0].id, text: 'a' }, { id: before[0].id, text: 'b' }])).status).toBe(400);
    expect((await put([{ id: 999999, text: 'a' }])).status).toBe(400);
    expect((await put('all')).status).toBe(400);
    await t.db.query("UPDATE videos SET transcript_status = 'pending' WHERE id = ?", [videoId]);
    expect((await put([{ id: before[0].id, text: 'a' }])).status).toBe(409);
  });

  test('another team gets 404, a learner 403, anonymous 401, and nothing changes', async () => {
    const { segments: before } = (await leadA.get(`/api/videos/${videoId}/transcript`)).body;
    const body = { segments: [{ id: before[0].id, text: 'hacked' }] };
    expect((await leadB.get(`/api/videos/${videoId}/transcript`)).status).toBe(404);
    expect((await leadB.put(`/api/videos/${videoId}/transcript`, body)).status).toBe(404);
    expect((await learner.get(`/api/videos/${videoId}/transcript`)).status).toBe(403);
    expect((await request(t.app).put(`/api/videos/${videoId}/transcript`).send(body)).status).toBe(401);
    expect((await segments())[0].text).toBe('Open the file');
  });

  test('retry queues the download again, only after a failure', async () => {
    await t.db.query('DELETE FROM jobs');
    expect((await leadA.post(`/api/videos/${videoId}/transcript/retry`, {})).status).toBe(409);
    await t.db.query("UPDATE videos SET transcript_status = 'failed' WHERE id = ?", [videoId]);
    const res = await leadA.post(`/api/videos/${videoId}/transcript/retry`, {});
    expect(res.status).toBe(200);
    expect(res.body.video.transcriptStatus).toBe('pending');
    const jobs = await t.db.query("SELECT payload FROM jobs WHERE type = 'fetch_transcript'");
    expect(jobs.map((j) => JSON.parse(j.payload))).toEqual([{ videoId }]);
    expect((await leadB.post(`/api/videos/${videoId}/transcript/retry`, {})).status).toBe(404);
  });

  test('a double retry queues one job and answers 409 the second time', async () => {
    await t.db.query('DELETE FROM jobs');
    await t.db.query("UPDATE videos SET transcript_status = 'failed' WHERE id = ?", [videoId]);
    const results = await Promise.all([1, 2].map(() => leadA.post(`/api/videos/${videoId}/transcript/retry`, {})));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.db.query("SELECT 1 FROM jobs WHERE type = 'fetch_transcript'")).toHaveLength(1);
  });
});
