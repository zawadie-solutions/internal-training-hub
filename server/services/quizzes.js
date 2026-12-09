import { audit } from './audit.js';
import { lockDraftVersion } from './versionLock.js';

/** Lesson quizzes (plan 2026-12-09, Q2 to Q5). A lead may keep 3 to 20 approved questions. */
export const QUIZ_LIMITS = { minQuestions: 3, maxQuestions: 20, question: 500, option: 200, explanation: 800, sourceRef: 100 };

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

const questionJson = (row) => ({
  id: row.id, position: row.position, question: row.question, options: parseList(row.options), correctIndex: row.correct_index,
  explanation: row.explanation, sourceRef: row.source_ref ?? null, aiDrafted: Boolean(row.ai_drafted),
});

/** The quiz of a version as a lead sees it, answers included. A version without one reads as status "none". */
export async function quizDetail(db, versionId) {
  const [quiz] = await db.query(
    `SELECT q.status, q.draft_status, q.draft_error, q.approved_at, u.name AS approved_by, v.status AS version_status
     FROM lesson_versions v LEFT JOIN quizzes q ON q.lesson_version_id = v.id LEFT JOIN users u ON u.id = q.approved_by WHERE v.id = ?`, [versionId]);
  const rows = await db.query('SELECT * FROM quiz_questions WHERE lesson_version_id = ? ORDER BY position', [versionId]);
  return {
    versionId: Number(versionId),
    status: quiz.status ?? 'none',
    draftStatus: quiz.draft_status ?? 'none',
    draftError: quiz.draft_error ?? null,
    approvedBy: quiz.status === 'approved' ? quiz.approved_by ?? null : null,
    approvedAt: quiz.status === 'approved' ? quiz.approved_at ?? null : null,
    editable: quiz.version_status === 'draft',
    questions: rows.map(questionJson),
  };
}

/** Locks the draft version (409 unless it is one) and the quiz row; refuses while an AI draft is being written. */
async function lockQuiz(tx, versionId) {
  await lockDraftVersion(tx, versionId);
  const [quiz] = await tx.query('SELECT status, draft_status FROM quizzes WHERE lesson_version_id = ? FOR UPDATE', [versionId]);
  if (quiz?.draft_status === 'pending') throw new QuizError(409, 'Wait until the AI draft is ready.');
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
      await tx.query("UPDATE quizzes SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE lesson_version_id = ?", [access.versionId]);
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
    await audit(tx, userId, 'quiz.update', 'version', access.versionId, { lessonId: access.lessonId, questions: questions.length });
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

/** True when the version has an approved quiz (publishing needs one, Q5). */
export async function hasApprovedQuiz(db, versionId) {
  const rows = await db.query("SELECT 1 FROM quizzes WHERE lesson_version_id = ? AND status = 'approved'", [versionId]);
  return rows.length > 0;
}

/**
 * Copies a version's quiz to a new draft, unapproved (Q4): the material may have changed, so the lead approves again.
 * An AI draft in progress on the source is not carried over. Call inside createDraft's transaction.
 */
export async function copyQuiz(tx, fromVersionId, toVersionId) {
  const copied = await tx.query('INSERT INTO quizzes (lesson_version_id) SELECT ? FROM quizzes WHERE lesson_version_id = ?', [toVersionId, fromVersionId]);
  if (copied.affectedRows !== 1) return;
  await tx.query(
    `INSERT INTO quiz_questions (lesson_version_id, position, question, options, correct_index, explanation, source_ref, ai_drafted)
     SELECT ?, position, question, options, correct_index, explanation, source_ref, ai_drafted FROM quiz_questions WHERE lesson_version_id = ?`,
    [toVersionId, fromVersionId]);
}
