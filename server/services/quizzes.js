import { enqueue } from '../jobs.js';
import { BUDGET_USED } from '../ai/provider.js';
import { audit } from './audit.js';
import { QUIZ_PASS_PERCENT } from './progress.js';
import { currentFingerprint, draftSourceProblem, draftSources, sourceFingerprint } from './quizSources.js';
import { lockDraftVersion } from './versionLock.js';

/** Lesson quizzes (plan 2026-12-09, Q2 to Q5). A lead may keep 3 to 20 approved questions. */
export const QUIZ_LIMITS = { minQuestions: 3, maxQuestions: 20, question: 500, option: 200, explanation: 800, sourceRef: 100 };
/** AI drafts one person may start in a UTC day (Q10). The only place this number lives. */
export const AI_DRAFTS_PER_DAY = 20;

export class QuizError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

const oneLine = (value) => value.replace(/\s+/g, ' ').trim();
const parseList = (value) => (typeof value === 'string' ? JSON.parse(value) : value);

/** One question as a lead sends it, cleaned; or the reason it is refused. */
function cleanQuestion(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Send the question as an object.' };
  const question = typeof input.question === 'string' ? oneLine(input.question) : '';
  if (!question) return { error: 'Write the question.' };
  if (question.length > QUIZ_LIMITS.question) return { error: `The question can have up to ${QUIZ_LIMITS.question} characters.` };
  if (!Array.isArray(input.options) || input.options.length !== 4) return { error: 'Give exactly four options.' };
  if (!input.options.every((o) => typeof o === 'string' && oneLine(o))) return { error: 'Fill in all four options.' };
  const options = input.options.map(oneLine);
  if (options.some((o) => o.length > QUIZ_LIMITS.option)) return { error: `Each option can have up to ${QUIZ_LIMITS.option} characters.` };
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return { error: 'The four options must all be different.' };
  if (!Number.isInteger(input.correctIndex) || input.correctIndex < 0 || input.correctIndex > 3) return { error: 'Mark which option is correct.' };
  if (input.explanation !== undefined && input.explanation !== null && typeof input.explanation !== 'string') return { error: 'The explanation must be text.' };
  const explanation = oneLine(input.explanation ?? '');
  if (explanation.length > QUIZ_LIMITS.explanation) return { error: `The explanation can have up to ${QUIZ_LIMITS.explanation} characters.` };
  if (input.sourceRef !== undefined && input.sourceRef !== null && typeof input.sourceRef !== 'string') return { error: 'The source must be text.' };
  const sourceRef = oneLine(input.sourceRef ?? '') || null;
  if (sourceRef && sourceRef.length > QUIZ_LIMITS.sourceRef) return { error: `The source can have up to ${QUIZ_LIMITS.sourceRef} characters.` };
  return { value: { id: input.id, question, options, correctIndex: input.correctIndex, explanation, sourceRef } };
}

/**
 * The questions as a lead saves them: up to 20, each with four different options and one marked correct. Fewer than 3
 * may be saved (work in progress) but not approved. Returns { questions } or { error } naming the question.
 */
export function cleanQuestions(list) {
  if (!Array.isArray(list)) return { error: 'Send the list of questions.' };
  if (list.length > QUIZ_LIMITS.maxQuestions) return { error: `A quiz can have up to ${QUIZ_LIMITS.maxQuestions} questions.` };
  const questions = [];
  for (const [i, item] of list.entries()) {
    const { value, error } = cleanQuestion(item);
    if (error) return { error: `Question ${i + 1}: ${error}` };
    questions.push(value);
  }
  if (new Set(questions.map((x) => x.question.toLowerCase())).size !== questions.length) return { error: 'Each question can appear only once.' };
  return { questions };
}

/** What POST .../quiz/draft answers (503) and the Draft button says while AI is off (AI_ENABLED=false). */
export const AI_OFF = 'AI drafting is turned off on this server. Write the questions by hand.';

const STALLED = 'The AI draft stopped before it finished. Try again or write the questions by hand.';

const questionJson = (row) => ({
  id: row.id, position: row.position, question: row.question, options: parseList(row.options), correctIndex: row.correct_index,
  explanation: row.explanation, sourceRef: row.source_ref ?? null, aiDrafted: Boolean(row.ai_drafted),
});

async function draftBlockedReason(db, versionId, ai) {
  if (!ai?.available) return AI_OFF;
  if (await ai.budgetUsed?.(db)) return BUDGET_USED;
  return draftSourceProblem(db, versionId);
}

/**
 * The quiz of a version as a lead sees it, answers included. A version without one reads as status "none".
 * `draftBlocked` is why an AI draft cannot start (AI off, the month's AI budget used up, or material without usable
 * text), null when it can, so the Draft button can say so before it is pressed. `ai` is the provider module (available
 * or not).
 */
export async function quizDetail(db, versionId, ai) {
  const [quiz] = await db.query(
    `SELECT q.status, q.draft_status, q.draft_error, q.draft_notice, q.approved_at, u.name AS approved_by, v.status AS version_status
     FROM lesson_versions v LEFT JOIN quizzes q ON q.lesson_version_id = v.id LEFT JOIN users u ON u.id = q.approved_by WHERE v.id = ?`, [versionId]);
  const rows = await db.query('SELECT * FROM quiz_questions WHERE lesson_version_id = ? ORDER BY position', [versionId]);
  // A draft whose job is gone (the worker gave up on it) reads as failed, so a screen that polls stops waiting.
  const stalled = quiz.draft_status === 'pending' && !(await draftRunning(db, versionId));
  return {
    versionId: Number(versionId),
    status: quiz.status ?? 'none',
    draftStatus: stalled ? 'failed' : quiz.draft_status ?? 'none',
    draftError: stalled ? STALLED : quiz.draft_error ?? null,
    draftNotice: quiz.draft_notice ?? null,
    approvedBy: quiz.status === 'approved' ? quiz.approved_by ?? null : null,
    approvedAt: quiz.status === 'approved' ? quiz.approved_at ?? null : null,
    editable: quiz.version_status === 'draft',
    questions: rows.map(questionJson),
    draftBlocked: await draftBlockedReason(db, versionId, ai),
    passPercent: QUIZ_PASS_PERCENT,
  };
}

/**
 * True while a draft_questions job for the version is waiting or running. A quiz left "pending" by a job that died
 * (the worker gave up on it) does not count, so it never blocks the lead for good.
 */
async function draftRunning(db, versionId) {
  const rows = await db.query(
    "SELECT 1 FROM jobs WHERE type = 'draft_questions' AND status IN ('queued', 'running') AND JSON_EXTRACT(payload, '$.versionId') = ? LIMIT 1", [Number(versionId)]);
  return rows.length > 0;
}

/** Locks the draft version (409 unless it is one), then the quiz row; refuses while an AI draft is being written. */
async function lockQuiz(tx, versionId) {
  await lockDraftVersion(tx, versionId);
  const [quiz] = await tx.query('SELECT status, draft_status FROM quizzes WHERE lesson_version_id = ? FOR UPDATE', [versionId]);
  if (quiz?.draft_status === 'pending' && await draftRunning(tx, versionId)) throw new QuizError(409, 'Wait until the AI draft is ready.');
  return quiz;
}

/**
 * Replaces every question of a draft's quiz. Any change takes the approval away (Q4). A question sent with the id of
 * one the AI drafted keeps that mark. `questions` comes from cleanQuestions.
 */
export async function saveQuestions(db, access, userId, questions) {
  await db.transaction(async (tx) => {
    const quiz = await lockQuiz(tx, access.versionId);
    const before = new Map((await tx.query('SELECT id, ai_drafted FROM quiz_questions WHERE lesson_version_id = ?', [access.versionId])).map((r) => [r.id, r.ai_drafted]));
    if (quiz) {
      // A draft left pending by a job that died is over once the lead writes the questions.
      await tx.query(
        "UPDATE quizzes SET status = 'draft', approved_by = NULL, approved_at = NULL, draft_status = IF(draft_status = 'pending', 'none', draft_status) WHERE lesson_version_id = ?",
        [access.versionId]);
    } else {
      await tx.query('INSERT INTO quizzes (lesson_version_id) VALUES (?)', [access.versionId]);
    }
    await tx.query('DELETE FROM quiz_questions WHERE lesson_version_id = ?', [access.versionId]);
    for (const [i, x] of questions.entries()) {
      await tx.query(
        `INSERT INTO quiz_questions (lesson_version_id, position, question, options, correct_index, explanation, source_ref, ai_drafted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [access.versionId, i + 1, x.question, JSON.stringify(x.options), x.correctIndex, x.explanation, x.sourceRef, before.get(x.id) ? 1 : 0]);
    }
    await audit(tx, userId, 'quiz.update', 'version', access.versionId,
      { lessonId: access.lessonId, questions: questions.length, ...(quiz?.status === 'approved' ? { unapproved: true } : {}) });
  });
}

/** Approves a draft's quiz once it has 3 to 20 valid questions (Q3). Approving an approved quiz changes nothing. */
export async function approveQuiz(db, access, userId) {
  await db.transaction(async (tx) => {
    const quiz = await lockQuiz(tx, access.versionId);
    if (quiz?.status === 'approved') return;
    const rows = await tx.query('SELECT * FROM quiz_questions WHERE lesson_version_id = ? ORDER BY position', [access.versionId]);
    const { questions, error } = cleanQuestions(rows.map(questionJson));
    if (!quiz || error || questions.length < QUIZ_LIMITS.minQuestions) {
      throw new QuizError(422, error ?? `A quiz needs ${QUIZ_LIMITS.minQuestions} to ${QUIZ_LIMITS.maxQuestions} questions before it can be approved.`);
    }
    await tx.query("UPDATE quizzes SET status = 'approved', approved_by = ?, approved_at = UTC_TIMESTAMP(3) WHERE lesson_version_id = ?", [userId, access.versionId]);
    await audit(tx, userId, 'quiz.approve', 'version', access.versionId, { lessonId: access.lessonId, questions: questions.length });
  });
}

/**
 * Queues an AI draft of the quiz (Q9, Q10): only on a draft version, not while one is being written, only when the
 * material has text, and at most AI_DRAFTS_PER_DAY per person per UTC day (counted from the audit log). The quiz keeps
 * its questions and approval until the draft arrives. Lock order as for saving: the version row, then the quiz row.
 */
export async function startDraft(db, access, userId) {
  await db.transaction(async (tx) => {
    const quiz = await lockQuiz(tx, access.versionId);
    const { sources, error } = await draftSources(tx, access.versionId);
    if (error) throw new QuizError(422, error);
    const [{ started }] = await tx.query(
      "SELECT COUNT(*) AS started FROM audit_log WHERE actor_id = ? AND action = 'quiz.draft' AND created_at >= UTC_DATE()", [userId]);
    if (Number(started) >= AI_DRAFTS_PER_DAY) {
      throw new QuizError(409, `You can start up to ${AI_DRAFTS_PER_DAY} AI drafts a day. Try again tomorrow or write the questions by hand.`);
    }
    if (quiz) {
      await tx.query("UPDATE quizzes SET draft_status = 'pending', draft_error = NULL, draft_notice = NULL WHERE lesson_version_id = ?", [access.versionId]);
    } else {
      await tx.query("INSERT INTO quizzes (lesson_version_id, draft_status) VALUES (?, 'pending')", [access.versionId]);
    }
    await enqueue(tx, 'draft_questions', { versionId: Number(access.versionId), source: sourceFingerprint(sources) });
    await audit(tx, userId, 'quiz.draft', 'version', access.versionId, { lessonId: access.lessonId });
  });
}

export const DRAFT_SOURCE_CHANGED = 'The lesson material changed while the AI was writing, so the draft was not stored. Start the draft again.';
export const DRAFT_STOPPED_BY_SUBMIT = 'The version was submitted for review, so the AI draft was stopped. Return it to draft to start another.';

/** Ends a pending draft with a message for the lead. Changes nothing if the draft is no longer pending. */
export async function failDraft(db, versionId, message) {
  await db.query("UPDATE quizzes SET draft_status = 'failed', draft_error = ? WHERE lesson_version_id = ? AND draft_status = 'pending'",
    [message.slice(0, 500), versionId]);
}

/**
 * Stores an AI draft in place of the quiz's questions, unapproved and marked ai_drafted (Q9). `questions` comes from
 * cleanQuestions; `source` is the fingerprint of the sources the AI was given; `notice` is what the lead is told about
 * the draft (cutNotice: the material was cut), or null. Returns 'stored', or why nothing was:
 * 'not_draft' (the version left draft), 'not_pending' (the lead moved on) or 'changed' (the material changed while the
 * AI wrote; the draft is then failed here with DRAFT_SOURCE_CHANGED). Material changes take the version lock too.
 */
export async function storeDraft(db, versionId, questions, source, notice = null) {
  return db.transaction(async (tx) => {
    const [version] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
    if (!version || version.status !== 'draft') return 'not_draft';
    const [quiz] = await tx.query('SELECT draft_status FROM quizzes WHERE lesson_version_id = ? FOR UPDATE', [versionId]);
    if (quiz?.draft_status !== 'pending') return 'not_pending';
    if ((await currentFingerprint(tx, versionId)) !== source) {
      await failDraft(tx, versionId, DRAFT_SOURCE_CHANGED);
      return 'changed';
    }
    await tx.query(
      "UPDATE quizzes SET status = 'draft', approved_by = NULL, approved_at = NULL, draft_status = 'ready', draft_error = NULL, draft_notice = ? WHERE lesson_version_id = ?",
      [notice, versionId]);
    await tx.query('DELETE FROM quiz_questions WHERE lesson_version_id = ?', [versionId]);
    for (const [i, x] of questions.entries()) {
      await tx.query(
        `INSERT INTO quiz_questions (lesson_version_id, position, question, options, correct_index, explanation, source_ref, ai_drafted)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        [versionId, i + 1, x.question, JSON.stringify(x.options), x.correctIndex, x.explanation, x.sourceRef]);
    }
    return 'stored';
  });
}

/**
 * The questions of a version's approved quiz with their answers, or null when it has none (a learner never sees a quiz
 * that is not approved). The caller decides what of them to send.
 */
export async function approvedQuestions(db, versionId) {
  const rows = await db.query(
    `SELECT qq.id, qq.question, qq.options, qq.correct_index, qq.explanation FROM quizzes q
     JOIN quiz_questions qq ON qq.lesson_version_id = q.lesson_version_id
     WHERE q.lesson_version_id = ? AND q.status = 'approved' ORDER BY qq.position, qq.id`, [versionId]);
  return rows.length ? rows.map((r) => ({ id: r.id, question: r.question, options: parseList(r.options), correctIndex: r.correct_index, explanation: r.explanation })) : null;
}

/**
 * Marks a learner's answers (Q8): `answers` is [{ questionId, choice }] with every question once and a choice 0 to 3.
 * Returns { error } or { scorePercent, choices (in question order), results }. A wrong answer is told the explanation
 * only, never the right option (decision of 10 December); a right one is told nothing more. The score is rounded down, so a pass is never rounded up to the pass mark. Answers whose
 * question ids are all numbers and none of them a current question come from a page showing an older quiz:
 * { error: 'changed' }, so the screen can reload it.
 */
export function scoreAttempt(questions, answers) {
  const refused = { error: 'Answer every question once, choosing one of its four options.' };
  if (Array.isArray(answers) && answers.length && answers.every((a) => Number.isInteger(a?.questionId))
    && !answers.some((a) => questions.some((q) => q.id === a.questionId))) return { error: 'changed' };
  if (!Array.isArray(answers) || answers.length !== questions.length) return refused;
  const chosen = new Map();
  for (const a of answers) {
    if (!a || typeof a !== 'object' || !Number.isInteger(a.choice) || a.choice < 0 || a.choice > 3) return refused;
    chosen.set(a.questionId, a.choice);
  }
  if (!questions.every((q) => chosen.has(q.id))) return refused;
  const results = questions.map((q) => {
    const correct = chosen.get(q.id) === q.correctIndex;
    return correct ? { questionId: q.id, correct } : { questionId: q.id, correct, explanation: q.explanation };
  });
  const right = results.filter((r) => r.correct).length;
  return {
    scorePercent: Math.floor((right * 100) / questions.length),
    choices: questions.map((q) => ({ questionId: q.id, choice: chosen.get(q.id) })),
    results,
  };
}

/** True when the version has an approved quiz (publishing needs one, Q5). */
export async function hasApprovedQuiz(db, versionId) {
  const rows = await db.query("SELECT 1 FROM quizzes WHERE lesson_version_id = ? AND status = 'approved'", [versionId]);
  return rows.length > 0;
}

/**
 * Copies a version's quiz to a new draft, unapproved (Q4): the material may have changed, so the lead approves again.
 * An AI draft in progress on the source is not carried over; a notice that its material was cut is, as the questions are. Call inside createDraft's transaction.
 */
export async function copyQuiz(tx, fromVersionId, toVersionId) {
  const copied = await tx.query('INSERT INTO quizzes (lesson_version_id, draft_notice) SELECT ?, draft_notice FROM quizzes WHERE lesson_version_id = ?', [toVersionId, fromVersionId]);
  if (copied.affectedRows !== 1) return;
  await tx.query(
    `INSERT INTO quiz_questions (lesson_version_id, position, question, options, correct_index, explanation, source_ref, ai_drafted)
     SELECT ?, position, question, options, correct_index, explanation, source_ref, ai_drafted FROM quiz_questions WHERE lesson_version_id = ?`,
    [toVersionId, fromVersionId]);
}
