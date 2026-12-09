import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { enqueue } from '../jobs.js';
import { audit } from '../services/audit.js';
import { contentAccess } from '../services/permissions.js';
import { beginVideoRemoval, DELETING_MESSAGE, removeMuxMedia } from '../services/videoRemoval.js';
import { lockDraftVersion } from '../services/versionLock.js';
import { assertRoomForVideo, storedVideoCount, videoJson } from '../services/videos.js';
import { toId } from '../validate.js';

const notSetUp = (res) => res.status(503).json({ error: 'Video is not set up on this server.' });
const readVideo = async (db, id) => (await db.query('SELECT * FROM videos WHERE id = ?', [id]))[0];
// A row left behind by a failed deletion carries the "being deleted" marker: say that deleting it again is the way on.
const alreadyHasVideo = async (db, res, versionId) => {
  const [existing] = await db.query('SELECT error_message FROM videos WHERE lesson_version_id = ?', [versionId]);
  return res.status(409).json({
    error: existing?.error_message === DELETING_MESSAGE
      ? 'This video is being deleted. Delete it again to remove it, then upload a new one.'
      : 'This version already has a video. Delete it first.',
  });
};
const SOP_LESSON = 'This is an SOP lesson. Videos go in a video lesson.';
const SEGMENT_TEXT_MAX = 2000;

class KindError extends Error {}

async function transcriptOf(db, videoId) {
  const [video] = await db.query('SELECT transcript_status, transcript_checked_at FROM videos WHERE id = ?', [videoId]);
  const segments = await db.query('SELECT id, position, start_ms, end_ms, text FROM transcript_segments WHERE video_id = ? ORDER BY position', [videoId]);
  return {
    status: video.transcript_status,
    checked: Boolean(video.transcript_checked_at),
    segments: segments.map((s) => ({ id: s.id, position: s.position, startMs: s.start_ms, endMs: s.end_ms, text: s.text })),
  };
}

export function videosRouter({ db, config, video }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  router.get('/usage', async (_req, res) => {
    res.json({ available: video.available, stored: await storedVideoCount(db), limit: config.maxStoredVideos || null });
  });

  // The version id arrives in the body, not the address, so this handler calls contentAccess directly (the same rule as loadAccess).
  router.post('/', async (req, res) => {
    if (!video.available) return notSetUp(res);
    const access = await contentAccess(db, req.auth.user, 'version', req.body?.versionId);
    if (!access) return res.status(404).json({ error: 'Not found.' });
    if (access.versionStatus !== 'draft') return res.status(409).json({ error: 'Only a draft can be changed. Start a new draft first.' });
    if (access.lessonKind === 'sop') return res.status(409).json({ error: SOP_LESSON });
    if ((await db.query('SELECT 1 FROM videos WHERE lesson_version_id = ?', [access.versionId])).length) return alreadyHasVideo(db, res, access.versionId);
    await assertRoomForVideo(db, config); // VideoLimitError answers 409 with its message

    // The checks above are a quick first look; the draft check that counts runs under the version lock, in the same
    // transaction as the insert, so a version submitted in between gets no video row (409 through DraftRequiredError).
    let videoId;
    try {
      videoId = await db.transaction(async (tx) => {
        await lockDraftVersion(tx, access.versionId);
        // Read after the version lock, so a change of kind that held it is seen.
        const [lesson] = await tx.query('SELECT l.kind FROM lessons l JOIN lesson_versions v ON v.lesson_id = l.id WHERE v.id = ?', [access.versionId]);
        if (lesson.kind === 'sop') throw new KindError();
        const created = await tx.query('INSERT INTO videos (lesson_version_id, created_by) VALUES (?, ?)', [access.versionId, req.auth.user.id]);
        return created.insertId;
      });
    } catch (err) {
      if (err instanceof KindError) return res.status(409).json({ error: SOP_LESSON });
      if (err.code === 'ER_DUP_ENTRY') return alreadyHasVideo(db, res, access.versionId);
      throw err;
    }
    try {
      const upload = await video.createUpload({ videoId, corsOrigin: config.appUrl });
      await db.query('UPDATE videos SET mux_upload_id = ? WHERE id = ?', [upload.uploadId, videoId]);
      await audit(db, req.auth.user.id, 'video.create', 'video', videoId, { versionId: access.versionId });
      return res.status(201).json({ video: videoJson(await readVideo(db, videoId)), uploadUrl: upload.url });
    } catch (err) {
      await db.query('DELETE FROM videos WHERE id = ?', [videoId]);
      throw err;
    }
  });

  router.get('/:id', loadAccess('video'), async (req, res) => {
    res.json({ video: videoJson(await readVideo(db, req.access.videoId)) });
  });

  router.post('/:id/upload-url', loadAccess('video'), async (req, res) => {
    if (!video.available) return notSetUp(res);
    const row = await readVideo(db, req.access.videoId);
    const upload = row.mux_upload_id ? await video.getUpload(row.mux_upload_id) : null;
    if (!upload || upload.status !== 'waiting' || !upload.url) {
      return res.status(409).json({ error: 'This upload is no longer waiting. Check the video status instead.' });
    }
    return res.json({ uploadUrl: upload.url });
  });

  router.get('/:id/transcript', loadAccess('video'), async (req, res) => res.json(await transcriptOf(db, req.access.videoId)));

  router.put('/:id/transcript', loadAccess('video'), async (req, res) => {
    const { segments, checked } = req.body ?? {};
    if (!Array.isArray(segments) || segments.length > 5000) return res.status(400).json({ error: 'segments must be a list.' });
    if (checked !== undefined && typeof checked !== 'boolean') return res.status(400).json({ error: 'checked must be true or false.' });
    const edits = [];
    for (const s of segments) {
      const id = toId(s?.id);
      const text = typeof s?.text === 'string' ? s.text.replace(/\s+/g, ' ').trim() : '';
      if (!id || !text || text.length > SEGMENT_TEXT_MAX || edits.some((e) => e.id === id)) {
        return res.status(400).json({ error: `Each segment needs its id once and text of 1 to ${SEGMENT_TEXT_MAX} characters.` });
      }
      edits.push({ id, text });
    }
    // Unchecking is for drafts only: a published or in-review version must not become unreviewed.
    if (checked === false && req.access.versionStatus !== 'draft') {
      return res.status(409).json({ error: 'Only a draft can be marked as not checked. Start a new draft first.' });
    }
    let refusal = null;
    await db.transaction(async (tx) => {
      // Lock the row first so a transcript download cannot replace the segments while this save runs.
      const [video] = await tx.query('SELECT transcript_status FROM videos WHERE id = ? FOR UPDATE', [req.access.videoId]);
      if (video.transcript_status !== 'ready') { refusal = [409, 'The transcript is not ready yet.']; return; }
      if (edits.length) {
        const own = await tx.query(`SELECT id FROM transcript_segments WHERE video_id = ? AND id IN (${edits.map(() => '?').join(',')})`, [req.access.videoId, ...edits.map((e) => e.id)]);
        if (own.length !== edits.length) { refusal = [400, 'A segment does not belong to this transcript.']; return; }
        await tx.query('UPDATE videos SET transcript_edited_at = UTC_TIMESTAMP(3) WHERE id = ?', [req.access.videoId]);
      }
      for (const e of edits) await tx.query('UPDATE transcript_segments SET text = ? WHERE id = ? AND video_id = ?', [e.text, e.id, req.access.videoId]);
      if (checked !== undefined) await tx.query(`UPDATE videos SET transcript_checked_at = ${checked ? 'UTC_TIMESTAMP(3)' : 'NULL'} WHERE id = ?`, [req.access.videoId]);
      await audit(tx, req.auth.user.id, 'transcript.edit', 'video', req.access.videoId, { segmentsChanged: edits.length, ...(checked === undefined ? {} : { checked }) });
    });
    if (refusal) return res.status(refusal[0]).json({ error: refusal[1] });
    return res.json(await transcriptOf(db, req.access.videoId));
  });

  router.post('/:id/transcript/retry', loadAccess('video'), async (req, res) => {
    let started = false;
    await db.transaction(async (tx) => {
      // One atomic step decides who retries: a second call finds the status already changed.
      const result = await tx.query("UPDATE videos SET transcript_status = 'pending' WHERE id = ? AND transcript_status = 'failed'", [req.access.videoId]);
      if (!result.affectedRows) return;
      started = true;
      await enqueue(tx, 'fetch_transcript', { videoId: req.access.videoId });
    });
    if (!started) return res.status(409).json({ error: 'Only a failed transcript can be tried again.' });
    return res.json({ video: videoJson(await readVideo(db, req.access.videoId)) });
  });

  router.delete('/:id', loadAccess('video'), async (req, res) => {
    if (req.body?.confirm !== true) return res.status(400).json({ error: 'Confirm the deletion to continue.' });
    if (req.access.versionStatus !== 'draft') {
      return res.status(409).json({ error: 'The video of a version that is in review, published or archived cannot be deleted. Start a new draft first.' });
    }
    if (!video.available) return notSetUp(res);
    // Three steps (see videoRemoval.js): mark the row errored under the version lock, then call Mux, then delete the row
    // under the lock again. If Mux fails or the version was submitted meanwhile, the row stays errored: delete it again
    // (a new upload is refused while the row exists).
    const row = await beginVideoRemoval(db, req.access.versionId);
    if (!row) return res.status(404).json({ error: 'Not found.' });
    const deletedAssetId = await removeMuxMedia(db, video, row);
    await db.transaction(async (tx) => {
      await lockDraftVersion(tx, row.lesson_version_id);
      const result = await tx.query('DELETE FROM videos WHERE id = ?', [row.id]);
      // A concurrent request may have deleted the row already: the answer stays 204, but only one audit entry is written.
      if (result.affectedRows) await audit(tx, req.auth.user.id, 'video.delete', 'video', row.id, { versionId: row.lesson_version_id, assetId: deletedAssetId });
    });
    return res.status(204).end();
  });

  return router;
}
