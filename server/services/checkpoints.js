import { AiError, BUDGET_USED } from '../ai/provider.js';
import { ASSESS_INSTRUCTIONS, ASSESS_SCHEMA, ASSESS_TASK, assessInput, readAssessment } from '../ai/checkpoints.js';
import { enqueue } from '../jobs.js';
import { toId } from '../validate.js';
import { audit } from './audit.js';
import { ANSWER_MAX_CHARS, CHECKPOINT_LIMITS, cleanAnswer, cleanCheckpoint } from './checkpointRules.js';
import { coachOpenFor, giveBackRequest, nothingBilled, requestsLeft, useRequest } from './coach.js';
import { openLesson } from './learning.js';
import { AI_DRAFTS_PER_DAY } from './quizzes.js';
import { clock, currentFingerprint, draftSourceProblem, draftSources, sourceFingerprint } from './quizSources.js';

export { ANSWER_MAX_CHARS, CHECKPOINT_LIMITS, cleanAnswer, cleanCheckpoint };

/**
 * Video checkpoints (plan 2026-12-10, C5; FR-AI-03). Leads manage them on a draft or the published version (spec
 * section 10) under the management rule (permissions.js, through the routes); learners see the approved checkpoints of
 * the published version under the learner rule (learning.js) and answer them. An answer is assessed by the AI at once,
 * or saved as pending and assessed by an assess_checkpoint job. Checkpoints never count toward completion.
 * Lock order: the version row, then checkpoint rows. Publishing takes the lesson row first, so there is no cycle.
 */
export class CheckpointError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

const EDITABLE = ['draft', 'published'];
export const NOT_EDITABLE = 'Checkpoints can be changed on a draft or the published version only.';
export const VIDEO_ONLY = 'Checkpoints are for video lessons only.';
export const CHECKPOINT_AI_OFF = 'AI drafting is turned off on this server. Write the checkpoints by hand.';
export const DRAFT_CHANGED = 'The transcript changed while the AI was writing, so the draft was not stored. Start the draft again.';
export const DRAFT_NOT_EDITABLE = 'The version is no longer a draft or the published version, so the AI draft was not stored.';
export const NOT_ASSESSED = 'Your answer could not be assessed. Answer again.';
/** The provider's public messages speak of quiz questions; on the checkpoint draft path they speak of checkpoints. */
export const checkpointWording = (message) => String(message ?? '')
  .replace('write the questions by hand', 'write the checkpoints by hand')
  .replace('draft questions from this material', 'draft checkpoints from this transcript');
export const CHECKPOINT_BUDGET_USED = checkpointWording(BUDGET_USED);
const STALLED = 'The AI draft stopped before it finished. Try again or write the checkpoints by hand.';
const WAIT_FOR_DRAFT = 'Wait until the AI draft is ready.';
// Transcript sent with an answer: the passages up to the checkpoint's time, the latest ones first, within this many characters.
export const ASSESS_CHAR_BUDGET = 12_000;
const AFTER_CHECKPOINT_MS = 5000;
const VERDICT_RANK = { incorrect: 1, partial: 2, correct: 3 };

const parseJson = (text, fallback) => {
  if (text === null || text === undefined) return fallback;
  try { return typeof text === 'string' ? JSON.parse(text) : text; } catch { return fallback; }
};

async function versionFacts(db, versionId) {
  const [row] = await db.query(
    `SELECT l.kind, v.status, vd.duration_seconds FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id
     LEFT JOIN videos vd ON vd.lesson_version_id = v.id WHERE v.id = ?`, [versionId]);
  return row ? { kind: row.kind, status: row.status, duration: row.duration_seconds === null ? null : Math.floor(Number(row.duration_seconds)) } : null;
}

/** True while a draft_checkpoints job for the version is waiting or running (one the worker gave up on does not count). */
async function draftRunning(db, versionId) {
  const rows = await db.query(
    "SELECT 1 FROM jobs WHERE type = 'draft_checkpoints' AND status IN ('queued', 'running') AND JSON_EXTRACT(payload, '$.versionId') = ? LIMIT 1", [Number(versionId)]);
  return rows.length > 0;
}

async function draftBlockedReason(db, versionId, ai, kind) {
  if (kind !== 'video') return VIDEO_ONLY;
  if (!ai?.available) return CHECKPOINT_AI_OFF;
  if (await ai.budgetUsed?.(db)) return CHECKPOINT_BUDGET_USED;
  return draftSourceProblem(db, versionId);
}

const checkpointJson = (row) => ({
  id: row.id, seconds: row.video_seconds, question: row.question, expectedAnswer: row.expected_answer,
  sourceRefs: parseJson(row.source_refs, []), aiDrafted: Boolean(row.ai_drafted), approved: row.status === 'approved',
  approvedBy: row.status === 'approved' ? row.approved_by_name ?? null : null,
  approvedAt: row.status === 'approved' ? row.approved_at ?? null : null,
});

/** A version's checkpoints as a lead sees them, expected answers included, with the state of its AI draft. */
export async function checkpointDetail(db, versionId, ai) {
  const facts = await versionFacts(db, versionId);
  const [draft] = await db.query('SELECT status, error, notice FROM checkpoint_drafts WHERE lesson_version_id = ?', [versionId]);
  const rows = await db.query(
    `SELECT c.*, u.name AS approved_by_name FROM checkpoints c LEFT JOIN users u ON u.id = c.approved_by
     WHERE c.lesson_version_id = ? ORDER BY c.video_seconds, c.id`, [versionId]);
  const stalled = draft?.status === 'pending' && !(await draftRunning(db, versionId));
  return {
    versionId: Number(versionId),
    applicable: facts.kind === 'video',
    editable: facts.kind === 'video' && EDITABLE.includes(facts.status),
    durationSeconds: facts.duration,
    draftStatus: stalled ? 'failed' : draft?.status ?? 'none',
    draftError: stalled ? STALLED : draft?.error ?? null,
    draftNotice: draft?.notice ?? null,
    draftBlocked: await draftBlockedReason(db, versionId, ai, facts.kind),
    maxCheckpoints: CHECKPOINT_LIMITS.maxCheckpoints,
    limits: { question: CHECKPOINT_LIMITS.question, expectedAnswer: CHECKPOINT_LIMITS.expectedAnswer },
    checkpoints: rows.map(checkpointJson),
  };
}

/**
 * Locks the version row and refuses a change: 422 on an SOP lesson, 409 unless it is a draft or the published version,
 * 409 while an AI draft is being written. Returns the version's facts.
 */
async function lockForChange(tx, versionId) {
  const [row] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
  const facts = await versionFacts(tx, versionId);
  if (!row || !facts) throw new CheckpointError(404, 'Not found.');
  if (facts.kind !== 'video') throw new CheckpointError(422, VIDEO_ONLY);
  if (!EDITABLE.includes(row.status)) throw new CheckpointError(409, NOT_EDITABLE);
  const [draft] = await tx.query('SELECT status FROM checkpoint_drafts WHERE lesson_version_id = ?', [versionId]);
  if (draft?.status === 'pending' && await draftRunning(tx, versionId)) throw new CheckpointError(409, WAIT_FOR_DRAFT);
  return facts;
}

const cleanOrRefuse = (body, duration) => {
  const { value, error } = cleanCheckpoint(body, duration);
  if (error) throw new CheckpointError(400, error);
  return value;
};

async function lockCheckpoint(tx, versionId, rawId) {
  const id = toId(rawId);
  const [row] = id ? await tx.query('SELECT id, status FROM checkpoints WHERE id = ? AND lesson_version_id = ? FOR UPDATE', [id, versionId]) : [];
  if (!row) throw new CheckpointError(404, 'Not found.');
  return row;
}

/** Adds a checkpoint, unapproved. */
export async function addCheckpoint(db, access, userId, body) {
  await db.transaction(async (tx) => {
    const facts = await lockForChange(tx, access.versionId);
    const value = cleanOrRefuse(body, facts.duration);
    const [{ n }] = await tx.query('SELECT COUNT(*) AS n FROM checkpoints WHERE lesson_version_id = ?', [access.versionId]);
    if (Number(n) >= CHECKPOINT_LIMITS.maxCheckpoints) throw new CheckpointError(409, `A version can have up to ${CHECKPOINT_LIMITS.maxCheckpoints} checkpoints.`);
    const made = await tx.query(
      "INSERT INTO checkpoints (lesson_version_id, video_seconds, question, expected_answer, source_refs) VALUES (?, ?, ?, ?, '[]')",
      [access.versionId, value.seconds, value.question, value.expectedAnswer]);
    await audit(tx, userId, 'checkpoint.create', 'version', access.versionId, { lessonId: access.lessonId, checkpointId: made.insertId });
  });
}

/**
 * Changes a checkpoint's time, question or expected answer. Any change takes the approval away, and the checkpoint
 * becomes the lead's own (ai_drafted 0), so a later AI draft never replaces it or the answers given to it.
 */
export async function updateCheckpoint(db, access, userId, rawId, body) {
  await db.transaction(async (tx) => {
    const facts = await lockForChange(tx, access.versionId);
    const row = await lockCheckpoint(tx, access.versionId, rawId);
    const value = cleanOrRefuse(body, facts.duration);
    await tx.query(
      "UPDATE checkpoints SET video_seconds = ?, question = ?, expected_answer = ?, ai_drafted = 0, status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ?",
      [value.seconds, value.question, value.expectedAnswer, row.id]);
    await audit(tx, userId, 'checkpoint.update', 'version', access.versionId,
      { lessonId: access.lessonId, checkpointId: row.id, ...(row.status === 'approved' ? { unapproved: true } : {}) });
  });
}

/** Deletes a checkpoint and the answers given to it. */
export async function deleteCheckpoint(db, access, userId, rawId) {
  await db.transaction(async (tx) => {
    await lockForChange(tx, access.versionId);
    const row = await lockCheckpoint(tx, access.versionId, rawId);
    await tx.query('DELETE FROM checkpoints WHERE id = ?', [row.id]);
    await audit(tx, userId, 'checkpoint.delete', 'version', access.versionId, { lessonId: access.lessonId, checkpointId: row.id });
  });
}

/** Approves a checkpoint: learners see it once its version is published. Approving an approved one changes nothing. */
export async function approveCheckpoint(db, access, userId, rawId) {
  await db.transaction(async (tx) => {
    await lockForChange(tx, access.versionId);
    const row = await lockCheckpoint(tx, access.versionId, rawId);
    if (row.status === 'approved') return;
    await tx.query("UPDATE checkpoints SET status = 'approved', approved_by = ?, approved_at = UTC_TIMESTAMP(3) WHERE id = ?", [userId, row.id]);
    await audit(tx, userId, 'checkpoint.approve', 'version', access.versionId, { lessonId: access.lessonId, checkpointId: row.id });
  });
}

/**
 * Queues an AI draft of the checkpoints from the version's ready transcript: at most AI_DRAFTS_PER_DAY a person per UTC
 * day (counted from the audit log, apart from quiz drafts). The job carries a fingerprint of the transcript.
 */
export async function startCheckpointDraft(db, access, userId) {
  await db.transaction(async (tx) => {
    await lockForChange(tx, access.versionId);
    const { sources, error } = await draftSources(tx, access.versionId);
    if (error) throw new CheckpointError(422, error);
    const [{ started }] = await tx.query(
      "SELECT COUNT(*) AS started FROM audit_log WHERE actor_id = ? AND action = 'checkpoint.draft' AND created_at >= UTC_DATE()", [userId]);
    if (Number(started) >= AI_DRAFTS_PER_DAY) {
      throw new CheckpointError(409, `You can start up to ${AI_DRAFTS_PER_DAY} AI drafts a day. Try again tomorrow or write the checkpoints by hand.`);
    }
    await tx.query(
      `INSERT INTO checkpoint_drafts (lesson_version_id, status) VALUES (?, 'pending')
       ON DUPLICATE KEY UPDATE status = 'pending', error = NULL, notice = NULL`, [access.versionId]);
    await enqueue(tx, 'draft_checkpoints', { versionId: Number(access.versionId), source: sourceFingerprint(sources) });
    await audit(tx, userId, 'checkpoint.draft', 'version', access.versionId, { lessonId: access.lessonId });
  });
}

/** Ends a pending draft with a message for the lead. Changes nothing if the draft is no longer pending. */
export async function failCheckpointDraft(db, versionId, message) {
  await db.query("UPDATE checkpoint_drafts SET status = 'failed', error = ? WHERE lesson_version_id = ? AND status = 'pending'",
    [message.slice(0, 500), versionId]);
}

/**
 * Stores an AI draft: the version's unapproved AI checkpoints are replaced; approved ones and those a lead wrote stay.
 * Returns 'stored', 'not_editable', 'not_pending' or 'changed' (the transcript changed; the draft is failed here).
 */
export async function storeCheckpointDraft(db, versionId, items, source, notice = null) {
  return db.transaction(async (tx) => {
    const [version] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
    if (!version || !EDITABLE.includes(version.status)) return 'not_editable';
    const [draft] = await tx.query('SELECT status FROM checkpoint_drafts WHERE lesson_version_id = ? FOR UPDATE', [versionId]);
    if (draft?.status !== 'pending') return 'not_pending';
    if ((await currentFingerprint(tx, versionId)) !== source) {
      await failCheckpointDraft(tx, versionId, DRAFT_CHANGED);
      return 'changed';
    }
    await tx.query("DELETE FROM checkpoints WHERE lesson_version_id = ? AND ai_drafted = 1 AND status = 'draft'", [versionId]);
    const [{ n }] = await tx.query('SELECT COUNT(*) AS n FROM checkpoints WHERE lesson_version_id = ?', [versionId]);
    for (const x of items.slice(0, Math.max(0, CHECKPOINT_LIMITS.maxCheckpoints - Number(n)))) {
      await tx.query(
        'INSERT INTO checkpoints (lesson_version_id, video_seconds, question, expected_answer, source_refs, ai_drafted) VALUES (?, ?, ?, ?, ?, 1)',
        [versionId, x.seconds, x.question, x.expectedAnswer, JSON.stringify(x.sourceRefs)]);
    }
    await tx.query("UPDATE checkpoint_drafts SET status = 'ready', error = NULL, notice = ? WHERE lesson_version_id = ?", [notice, versionId]);
    return 'stored';
  });
}

/** Copies a version's checkpoints to a new draft, unapproved and without answers. Call inside createDraft's transaction. */
export async function copyCheckpoints(tx, fromVersionId, toVersionId) {
  await tx.query(
    `INSERT INTO checkpoints (lesson_version_id, video_seconds, question, expected_answer, source_refs, ai_drafted)
     SELECT ?, video_seconds, question, expected_answer, source_refs, ai_drafted FROM checkpoints WHERE lesson_version_id = ? ORDER BY video_seconds, id`,
    [toVersionId, fromVersionId]);
}

// ---- Learners ----

const answerJson = (row) => ({
  id: row.id, status: row.status, answer: row.answer, verdict: row.verdict ?? null, feedback: row.feedback ?? null,
  sources: parseJson(row.sources, []), error: row.status === 'failed' ? row.error ?? NOT_ASSESSED : null,
  createdAt: row.created_at, assessedAt: row.assessed_at ?? null,
});

/** A checkpoint as a learner sees it: never the expected answer or its sources; only this person's own answers. */
function learnerJson(checkpoint, answers) {
  const best = answers.reduce((top, a) => (a.status === 'assessed' && VERDICT_RANK[a.verdict] > (VERDICT_RANK[top] ?? 0) ? a.verdict : top), null);
  const latest = answers.at(-1);
  return {
    id: checkpoint.id, seconds: checkpoint.video_seconds, question: checkpoint.question,
    answered: answers.length > 0, best, attempts: answers.length, latest: latest ? answerJson(latest) : null,
  };
}

const answersOf = (db, userId, checkpointIds) => (checkpointIds.length
  ? db.query(`SELECT * FROM checkpoint_answers WHERE user_id = ? AND checkpoint_id IN (${checkpointIds.map(() => '?').join(',')}) ORDER BY id`, [userId, ...checkpointIds])
  : []);

/** GET /api/learn/lessons/:id/checkpoints: the approved checkpoints of the published version, or null. */
export async function learnCheckpoints(db, config, user, rawLessonId) {
  const lesson = await openLesson(db, user, rawLessonId);
  if (!lesson) return null;
  const rows = lesson.kind === 'video'
    ? await db.query("SELECT id, video_seconds, question FROM checkpoints WHERE lesson_version_id = ? AND status = 'approved' ORDER BY video_seconds, id", [lesson.version_id])
    : [];
  const answers = await answersOf(db, user.id, rows.map((r) => r.id));
  return {
    lessonId: lesson.lesson_id,
    answerMaxChars: ANSWER_MAX_CHARS,
    dailyLimit: config.coach.dailyLimit,
    remaining: await requestsLeft(db, user.id, config.coach.dailyLimit),
    checkpoints: rows.map((r) => learnerJson(r, answers.filter((a) => a.checkpoint_id === r.id))),
  };
}

/** An approved checkpoint of the published version of a video lesson this person can open, or null. */
export async function openCheckpoint(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT c.id, c.lesson_version_id, c.video_seconds, c.question, l.id AS lesson_id FROM checkpoints c
     JOIN lesson_versions v ON v.id = c.lesson_version_id JOIN lessons l ON l.id = v.lesson_id AND l.published_version_id = v.id
     WHERE c.id = ? AND c.status = 'approved' AND v.status = 'published' AND l.kind = 'video'`, [id]);
  if (!row) return null;
  const lesson = await openLesson(db, user, row.lesson_id);
  return lesson?.version_id === row.lesson_version_id ? row : null;
}

/**
 * The transcript sent with an answer: one source per segment of the checkpoint's version up to just after its time,
 * the latest within ASSESS_CHAR_BUDGET, in video order. Each has a link the browser can seek to.
 */
async function assessSources(db, versionId, seconds) {
  const rows = await db.query(
    `SELECT s.start_ms, s.text FROM transcript_segments s JOIN videos v ON v.id = s.video_id
     WHERE v.lesson_version_id = ? AND v.transcript_status = 'ready' AND s.start_ms <= ? ORDER BY s.position DESC, s.id DESC`,
    [versionId, seconds * 1000 + AFTER_CHECKPOINT_MS]);
  const kept = [];
  let used = 0;
  for (const r of rows) {
    const text = r.text.trim();
    if (!text) continue;
    if (used + text.length > ASSESS_CHAR_BUDGET) break;
    used += text.length;
    kept.push({ startMs: r.start_ms, text });
  }
  return kept.reverse().map((r, i) => ({
    id: `S${i + 1}`, type: 'video', label: `Video ${clock(r.startMs)}`, text: r.text, link: { type: 'video', seconds: Math.floor(r.startMs / 1000) },
  }));
}

/**
 * Assesses one pending answer through the provider (budget stop and ai_usage logging apply). Returns true when it was
 * stored, false when the answer is gone or no longer pending; an AI failure is thrown as the AiError.
 */
export async function assessAnswer(db, ai, answerId) {
  const [row] = await db.query(
    `SELECT a.id, a.answer, a.status, c.lesson_version_id, c.video_seconds, c.question, c.expected_answer
     FROM checkpoint_answers a JOIN checkpoints c ON c.id = a.checkpoint_id WHERE a.id = ?`, [answerId]);
  if (!row || row.status !== 'pending') return false;
  const sources = await assessSources(db, row.lesson_version_id, row.video_seconds);
  const result = await ai.structured({
    db,
    task: ASSESS_TASK,
    model: ai.models.default,
    instructions: ASSESS_INSTRUCTIONS,
    input: assessInput({ question: row.question, expectedAnswer: row.expected_answer, sources, answer: row.answer }),
    schemaName: 'checkpoint_assessment',
    schema: ASSESS_SCHEMA,
    maxOutputTokens: 1000,
    validate: readAssessment,
  });
  // Only the ids that were supplied, once each (spec section 9).
  const ids = new Set(result.sourceIds.filter((id) => typeof id === 'string'));
  const cited = sources.filter((s) => ids.has(s.id)).map(({ id, type, label, link }) => ({ id, type, label, link }));
  // No valid source is not covered (spec section 9): a "correct" the model cannot support counts as partial.
  const verdict = result.verdict === 'correct' && !cited.length ? 'partial' : result.verdict;
  await db.query(
    `UPDATE checkpoint_answers SET status = 'assessed', pending_key = NULL, verdict = ?, feedback = ?, sources = ?, error = NULL,
       assessed_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'pending'`,
    [verdict, result.feedback, JSON.stringify(cited), row.id]);
  return true;
}

/** Ends a pending answer that cannot be assessed; the learner may answer again. True when it was still pending. */
export async function failAnswer(db, answerId, message = NOT_ASSESSED) {
  const result = await db.query(
    "UPDATE checkpoint_answers SET status = 'failed', pending_key = NULL, error = ? WHERE id = ? AND status = 'pending'", [message.slice(0, 500), answerId]);
  return result.affectedRows === 1;
}

/**
 * Ends a pending answer for which nothing was billed (nothingBilled in coach.js: AI off, budget or quota, busy,
 * unreachable, access lost) and gives back the coach request it used, on the day it was given. Only once.
 */
export async function abandonAnswer(db, answerId) {
  const [row] = await db.query('SELECT user_id, created_at FROM checkpoint_answers WHERE id = ?', [answerId]);
  if (row && await failAnswer(db, answerId)) await giveBackRequest(db, row.user_id, new Date(row.created_at));
}

/**
 * True while the answer may still be assessed: the coach is still open to its author (AI on, AI_COACH_ENABLED,
 * coachOpenFor), the author is active and can still open the lesson, and the checkpoint is still approved on the
 * lesson's current published version (openCheckpoint). The job asks before every call.
 */
export async function answerStillOpen(db, { config, ai }, answerId) {
  const [row] = await db.query(
    `SELECT a.checkpoint_id, u.id, u.role, u.status FROM checkpoint_answers a JOIN users u ON u.id = a.user_id WHERE a.id = ?`, [answerId]);
  if (!row || row.status !== 'active') return false;
  const user = { id: row.id, role: row.role, status: row.status };
  if (!coachOpenFor(config, ai, user)) return false;
  return Boolean(await openCheckpoint(db, user, row.checkpoint_id));
}

/**
 * POST /api/learn/checkpoints/:id/answers. Uses one of the person's daily coach requests (shared with the coach, C3).
 * With the AI unavailable or the budget used up the answer waits as pending and an assess_checkpoint job assesses it
 * later; the request stays used, so the job makes no second one (it is given back if the answer ends with nothing
 * billed, abandonAnswer). One pending answer per person and checkpoint.
 */
export async function answerCheckpoint(db, { config, ai, now = () => new Date() }, user, rawId, text) {
  const checkpoint = await openCheckpoint(db, user, rawId);
  if (!checkpoint) throw new CheckpointError(404, 'Not found.');
  const limit = config.coach.dailyLimit;
  let answerId;
  try {
    answerId = (await db.query(
      "INSERT INTO checkpoint_answers (checkpoint_id, user_id, answer, status, pending_key) VALUES (?, ?, ?, 'pending', ?)",
      [checkpoint.id, user.id, text, checkpoint.id])).insertId;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new CheckpointError(409, 'Your last answer to this checkpoint is still being assessed. Wait for its feedback.');
    if (err.code === 'ER_NO_REFERENCED_ROW_2') throw new CheckpointError(404, 'Not found.');      // deleted meanwhile
    throw err;
  }
  if (!(await useRequest(db, user.id, limit, now()))) {
    await db.query('DELETE FROM checkpoint_answers WHERE id = ?', [answerId]);
    throw new CheckpointError(429, `You have used today's ${limit} coach requests. Try again tomorrow; you can go on watching.`);
  }

  // Queued for later only when nothing was billed (budget, quota, busy, unreachable). A billed answer that cannot be
  // used (unreadable, refused, cut off) fails at once and keeps the request, so it cannot be repeated for free.
  let later = true;
  if (!(await ai.budgetUsed(db))) {
    try {
      await assessAnswer(db, ai, answerId);
      later = false;
    } catch (err) {
      if (!(err instanceof AiError)) console.error(`[checkpoints] answer ${answerId} not assessed: ${err.message}`);
      else if (!nothingBilled(err.outcome)) {
        await failAnswer(db, answerId);
        later = false;
      }
    }
  }
  if (later) await enqueue(db, 'assess_checkpoint', { answerId });

  const answers = await answersOf(db, user.id, [checkpoint.id]);
  const mine = answers.find((a) => a.id === answerId);
  if (!mine) throw new CheckpointError(404, 'Not found.');           // the lead deleted the checkpoint meanwhile
  return {
    checkpoint: learnerJson(checkpoint, answers),
    answer: answerJson(mine),
    remaining: await requestsLeft(db, user.id, limit, now()),
  };
}
