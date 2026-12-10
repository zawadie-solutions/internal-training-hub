import { enqueue } from '../jobs.js';
import { deleteStoredFile } from '../storage.js';
import { materialJson } from './materialFiles.js';
import { audit } from './audit.js';
import { copyCheckpoints } from './checkpoints.js';
import { reviewerIds } from './permissions.js';
import { copyQuiz, DRAFT_STOPPED_BY_SUBMIT, failDraft, hasApprovedQuiz } from './quizzes.js';
import { lockVersionForDeletion } from './versionLock.js';
import { DELETING_MESSAGE, markVideoDeleting, notBeingDeleted, removeMuxMedia } from './videoRemoval.js';
import { videoJson } from './videos.js';

export class PublishError extends Error {
  constructor(status, publicMessage, problems = undefined) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
    this.problems = problems;
  }
}
const conflict = (message) => new PublishError(409, message);

/**
 * What stops this version from being published (FR-PUB-02), in the order a lead would fix them. The quiz comes last
 * (Q5): a lead writes or drafts it from the material.
 */
export async function publishProblems(db, versionId) {
  const problems = await contentProblems(db, versionId);
  if (!(await hasApprovedQuiz(db, versionId))) problems.push({ code: 'no_quiz', message: 'Write or draft the quiz and approve it.' });
  return problems;
}

async function contentProblems(db, versionId) {
  const [version] = await db.query('SELECT v.title, l.kind FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id WHERE v.id = ?', [versionId]);
  const problems = [];
  if (!version.title.trim()) problems.push({ code: 'title', message: 'Give the lesson a title.' });
  if (version.kind === 'sop') {
    const [doc] = await db.query("SELECT status FROM materials WHERE lesson_version_id = ? AND type = 'sop' LIMIT 1", [versionId]);
    if (!doc) problems.push({ code: 'no_document', message: 'Upload the SOP document.' });
    else if (doc.status === 'processing') problems.push({ code: 'document_not_ready', message: 'Wait until the document has been checked.' });
    else if (doc.status === 'failed') problems.push({ code: 'document_failed', message: 'The document could not be read. Delete it and upload it again.' });
    return problems;
  }
  const [video] = await db.query('SELECT status, transcript_status, transcript_checked_at FROM videos WHERE lesson_version_id = ?', [versionId]);
  if (!video) problems.push({ code: 'no_content', message: 'Add a video.' });
  if (video) {
    if (video.status !== 'ready') problems.push({ code: 'video_not_ready', message: video.status === 'errored' ? 'The video could not be processed. Upload it again.' : 'Wait until the video has finished processing.' });
    else if (video.transcript_status !== 'ready') problems.push({ code: 'transcript_not_ready', message: 'The transcript is not ready yet. If it failed, try again.' });
    else if (!video.transcript_checked_at) problems.push({ code: 'transcript_not_checked', message: 'Read the transcript, correct any internal terms and mark it as checked.' });
  }
  return problems;
}

export async function versionDetail(db, versionId) {
  const [v] = await db.query(
    `SELECT v.id, v.lesson_id, l.kind, v.version_no, v.title, v.summary, v.status, v.published_at, u.name AS published_by
     FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id LEFT JOIN users u ON u.id = v.published_by WHERE v.id = ?`, [versionId]);
  const [video] = await db.query('SELECT * FROM videos WHERE lesson_version_id = ?', [versionId]);
  const materials = await db.query('SELECT * FROM materials WHERE lesson_version_id = ? ORDER BY type, position, id', [versionId]);
  const [note] = await db.query(
    'SELECT n.comment, n.created_at, u.name FROM review_notes n LEFT JOIN users u ON u.id = n.created_by WHERE n.lesson_version_id = ?', [versionId]);
  return {
    reviewNote: note ? { comment: note.comment, by: note.name ?? null, at: note.created_at } : null,
    id: v.id, lessonId: v.lesson_id, kind: v.kind, versionNo: v.version_no, title: v.title, summary: v.summary, status: v.status,
    publishedAt: v.published_at ?? null, publishedBy: v.published_by ?? null,
    video: video ? videoJson(video) : null,
    materials: materials.map(materialJson),
    problems: await publishProblems(db, versionId),
  };
}

const lockLesson = (tx, lessonId) => tx.query('SELECT id, published_version_id FROM lessons WHERE id = ? FOR UPDATE', [lessonId]).then((r) => r[0]);

/** A new draft of the lesson, sharing the previous version's media. */
export async function createDraft(db, lessonId, userId) {
  return db.transaction(async (tx) => {
    const lesson = await lockLesson(tx, lessonId);
    const [{ open }] = await tx.query("SELECT COUNT(*) AS open FROM lesson_versions WHERE lesson_id = ? AND status IN ('draft', 'in_review')", [lessonId]);
    if (Number(open) > 0) throw conflict('This lesson already has a draft or a version in review. Finish or delete it first.');
    // A version whose video is being deleted is never the source: its Mux asset is about to go (or already has).
    const [source] = await tx.query(
      `SELECT v.id, v.title, v.summary FROM lesson_versions v LEFT JOIN videos m ON m.lesson_version_id = v.id
       WHERE v.lesson_id = ? AND ${notBeingDeleted('m')}
       ORDER BY (v.id = ?) DESC, v.version_no DESC LIMIT 1`, [lessonId, DELETING_MESSAGE, lesson.published_version_id ?? 0]);
    if (!source) throw conflict('Finish deleting the other version first.');
    const [{ next }] = await tx.query('SELECT MAX(version_no) + 1 AS next FROM lesson_versions WHERE lesson_id = ?', [lessonId]);
    const created = await tx.query('INSERT INTO lesson_versions (lesson_id, version_no, title, summary, created_by) VALUES (?, ?, ?, ?, ?)', [lessonId, next, source.title, source.summary, userId]);
    const draftId = created.insertId;
    const [video] = await tx.query('SELECT * FROM videos WHERE lesson_version_id = ?', [source.id]);
    if (video) {
      // Both transcript timestamps are copied: a copy that lost them would let a late transcript download overwrite corrections.
      const copy = await tx.query(
        `INSERT INTO videos (lesson_version_id, mux_upload_id, mux_asset_id, mux_playback_id, mux_track_id, status, transcript_status,
           error_message, duration_seconds, transcript_checked_at, transcript_edited_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [draftId, video.mux_upload_id, video.mux_asset_id, video.mux_playback_id, video.mux_track_id, video.status, video.transcript_status,
          video.error_message, video.duration_seconds, video.transcript_checked_at, video.transcript_edited_at, userId]);
      await tx.query('INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) SELECT ?, position, start_ms, end_ms, text FROM transcript_segments WHERE video_id = ?', [copy.insertId, video.id]);
    }
    for (const m of await tx.query('SELECT * FROM materials WHERE lesson_version_id = ?', [source.id])) {
      const copy = await tx.query(
        `INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, caption, description, position, status, extract_error,
           pii_confirmed_at, ai_description, description_approved_at, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [draftId, m.type, m.stored_name, m.original_name, m.mime, m.size, m.caption, m.description, m.position, m.status, m.extract_error,
          m.pii_confirmed_at, m.ai_description, m.description_approved_at, userId]);
      await tx.query('INSERT INTO material_chunks (material_id, position, heading_or_page, text) SELECT ?, position, heading_or_page, text FROM material_chunks WHERE material_id = ?', [copy.insertId, m.id]);
    }
    await copyQuiz(tx, source.id, draftId);
    await copyCheckpoints(tx, source.id, draftId);
    await audit(tx, userId, 'version.create', 'version', draftId, { lessonId, from: source.id });
    return draftId;
  });
}

/**
 * One state change. Lock order in every publishing transaction: the lesson row first, then the version row. The
 * material routes lock only the version row (lockDraftVersion), so the two cannot wait on each other in a cycle.
 */
const PAST = { submit: 'submitted', revert: 'returned to draft', publish: 'published', archive: 'archived' };
async function move(db, access, userId, { from, to, action, extra }) {
  return db.transaction(async (tx) => {
    const lesson = await lockLesson(tx, access.lessonId);
    const [row] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [access.versionId]);
    if (row.status !== from) throw conflict(`Only a version that is ${from.replace('_', ' ')} can be ${PAST[action]}.`);
    const details = await extra?.(tx, lesson);
    await tx.query('UPDATE lesson_versions SET status = ? WHERE id = ?', [to, access.versionId]);
    await audit(tx, userId, `version.${action}`, 'version', access.versionId, { lessonId: access.lessonId, ...details });
  });
}

const clearNote = (tx, versionId) => tx.query('DELETE FROM review_notes WHERE lesson_version_id = ?', [versionId]);

/** Submitting starts a new review round: the old comment goes and everyone who may review it is emailed (FR-PUB-04). */
export const submitVersion = (db, access, userId) => move(db, access, userId, {
  from: 'draft', to: 'in_review', action: 'submit',
  extra: async (tx) => {
    await clearNote(tx, access.versionId);
    // A pending AI draft must not replace the quiz that goes to review (it would land after a return to draft).
    await failDraft(tx, access.versionId, DRAFT_STOPPED_BY_SUBMIT);
    // An email from an earlier round that has not gone out yet is replaced, so nobody is told twice.
    await tx.query("DELETE FROM jobs WHERE type = 'send_email' AND status = 'queued' AND payload LIKE ?", [`%"kind":"review"%"versionId":${Number(access.versionId)},%`]);
    // Queued in the same transaction, so a refused or failed submission sends nothing.
    for (const reviewer of await reviewerIds(tx, access.teamId, userId)) {
      await enqueue(tx, 'send_email', { kind: 'review', userId: reviewer, versionId: access.versionId, submittedBy: userId });
    }
  },
});

export const revertVersion = (db, access, userId, comment = '') => move(db, access, userId, {
  from: 'in_review', to: 'draft', action: 'revert',
  extra: async (tx) => {
    await clearNote(tx, access.versionId);
    if (comment) await tx.query('INSERT INTO review_notes (lesson_version_id, comment, created_by) VALUES (?, ?, ?)', [access.versionId, comment, userId]);
    return { hasComment: Boolean(comment) };          // the text itself stays out of the audit log
  },
});

export async function publishVersion(db, access, userId) {
  // Checked first and outside the lock so a draft answers 409 before the list of problems.
  const [row] = await db.query('SELECT status FROM lesson_versions WHERE id = ?', [access.versionId]);
  if (row.status !== 'in_review') throw conflict('Only a version that is in review can be published. Submit it for review first.');
  await move(db, access, userId, {
    from: 'in_review', to: 'published', action: 'publish',
    extra: async (tx, lesson) => {
      // Checked again under the lock, so what is published is what was checked.
      const problems = await publishProblems(tx, access.versionId);
      if (problems.length) throw new PublishError(422, 'This lesson cannot be published yet.', problems);
      if (lesson.published_version_id && lesson.published_version_id !== access.versionId) {
        await tx.query("UPDATE lesson_versions SET status = 'archived' WHERE id = ? AND status = 'published'", [lesson.published_version_id]);
      }
      await tx.query('UPDATE lesson_versions SET published_by = ?, published_at = UTC_TIMESTAMP(3) WHERE id = ?', [userId, access.versionId]);
      await tx.query('UPDATE lessons SET published_version_id = ? WHERE id = ?', [access.versionId, access.lessonId]);
      // The auto-archive of the previous version would otherwise be unaudited.
      return { replaced: lesson.published_version_id && lesson.published_version_id !== access.versionId ? lesson.published_version_id : null };
    },
  });
}

export const archiveVersion = (db, access, userId) => move(db, access, userId, {
  from: 'published', to: 'archived', action: 'archive',
  extra: (tx, lesson) => (lesson.published_version_id === access.versionId
    ? tx.query('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [access.lessonId]) : undefined),
});

const DELETABLE = ['draft', 'archived'];
const NOT_DELETABLE = 'Only a draft or an archived version can be deleted.';
const ONLY_VERSION = 'The only version of a lesson cannot be deleted.';

/**
 * A lesson must keep at least one version besides the one being deleted whose video is not itself being deleted (a
 * version without a video counts). Counting rows alone would let two deletions at once each rely on the other.
 * Call under the lesson lock.
 */
async function assertAnotherSurvives(tx, lessonId, versionId) {
  const [{ survivors }] = await tx.query(
    `SELECT COUNT(*) AS survivors FROM lesson_versions v LEFT JOIN videos m ON m.lesson_version_id = v.id
     WHERE v.lesson_id = ? AND v.id <> ? AND ${notBeingDeleted('m')}`, [lessonId, versionId, DELETING_MESSAGE]);
  if (Number(survivors) < 1) throw conflict(ONLY_VERSION);
}

/**
 * Deletes a draft or an archived version (never the published one, never a lesson's only version). A Mux asset or a
 * stored file goes only when no other version row refers to it, published versions included. A second delete of a
 * version that is already gone does nothing.
 */
export async function deleteVersion(db, access, userId, { video, uploadDir }) {
  // Step 1, lock order lesson row then version row: re-check the state and the only-version rule, then mark the video
  // errored (it can no longer be published). Step 2: Mux. Step 3 is the transaction below. If Mux fails or step 3 refuses,
  // the version stays and its video stays errored: the lead can only delete again (a new upload is refused while the video row exists).
  const begun = await db.transaction(async (tx) => {
    await lockLesson(tx, access.lessonId);
    if (await lockVersionForDeletion(tx, access.versionId, DELETABLE, NOT_DELETABLE) === null) return { gone: true };
    await assertAnotherSurvives(tx, access.lessonId, access.versionId);       // refused before Mux is called or anything is marked
    return { row: await markVideoDeleting(tx, access.versionId) };
  });
  if (begun.gone) return;
  if (begun.row) await removeMuxMedia(db, video, begun.row);
  let files = [];
  await db.transaction(async (tx) => {
    await lockLesson(tx, access.lessonId);
    const status = await lockVersionForDeletion(tx, access.versionId, DELETABLE, NOT_DELETABLE);   // it may have been submitted while Mux was called
    if (status === null) return;                                                                    // a concurrent request deleted it
    await assertAnotherSurvives(tx, access.lessonId, access.versionId);
    // Read under the locks, so a material added while Mux was being called is in the list (the delete cascades to it).
    files = (await tx.query('SELECT DISTINCT stored_name FROM materials WHERE lesson_version_id = ?', [access.versionId])).map((r) => r.stored_name);
    await tx.query('DELETE FROM lesson_versions WHERE id = ?', [access.versionId]);  // cascades to the video, transcript, materials, chunks, quiz and checkpoints
    await audit(tx, userId, 'version.delete', 'version', access.versionId, { lessonId: access.lessonId, status });
  });
  for (const name of files) {
    const [{ others }] = await db.query('SELECT COUNT(*) AS others FROM materials WHERE stored_name = ?', [name]);
    if (Number(others) === 0) await deleteStoredFile(uploadDir, name);
  }
}
