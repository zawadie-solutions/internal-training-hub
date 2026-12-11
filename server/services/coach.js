import { AiError } from '../ai/provider.js';
import { COACH_INSTRUCTIONS, COACH_SCHEMA, COACH_TASK, coachInput, readAnswer } from '../ai/coachAnswer.js';
import { enqueue } from '../jobs.js';
import { audit } from './audit.js';
import { coachScope, keepKnownSources, laterForPrompt, leaksLater, lessonKnowledge, publicSources } from './coachSources.js';
import { LEADS } from './handover.js';
import { openLesson } from './learning.js';
import { contentAccess } from './permissions.js';

/**
 * The ask-the-coach chat and its escalations (plan 2026-12-10, C3 and C4; FR-AI-04 to FR-AI-06). Who may open a lesson
 * is the learner rule in learning.js (through openLesson and lessonKnowledge); who may see and answer an escalation is
 * the management rule in permissions.js.
 */
export const QUESTION_MAX_CHARS = 1000;
export const REPLY_MAX_CHARS = 2000;
export const HISTORY_TURNS = 6;          // messages sent back to the model, learner and coach together
const HISTORY_SHOWN = 100;
const MAX_OUTPUT_TOKENS = 1000;
// Outcomes where nothing was billed: no attempt was sent, none came back, or OpenAI refused the request itself (a 4xx
// such as a wrong key or model, never billed). Only then is the request given back, so a billed answer that could not
// be used (cut off, refused, unreadable) cannot be repeated for free.
const NOTHING_BILLED = new Set(['budget', 'quota', 'connection', 'timeout', 'rate_limited', 'server_error']);
export const nothingBilled = (outcome) => NOTHING_BILLED.has(outcome) || (/^api_4\d\d$/.test(outcome ?? '') && outcome !== 'api_429');

export const COACH_BUDGET_USED = 'The coach is unavailable: the AI budget for this month is used up. Try again next month, or ask your team lead.';
export const COACH_UNAVAILABLE = 'The coach is unavailable right now. Try again in a few minutes.';
/** The OpenAI account's quota is reached: not our monthly budget, so it is not called that. */
export const COACH_SERVICE_DOWN = 'The AI service is not available right now. Try again later, or ask your team lead.';
export const NOT_COVERED = 'The lesson material does not cover this question.';
/** D2: the answer is in a part of the video the person has not watched yet. Never sent on to a lead. */
export const WATCH_MORE = 'This is covered later in the video. Keep watching, then ask again.';
/** D2: an SOP lesson's coach answers only once the person has marked the SOP read. */
export const READ_FIRST = 'Read the SOP and mark it as read, then ask the coach.';

export class CoachError extends Error {
  constructor(status, publicMessage, code = null) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
    this.code = code;
  }
}

/** The coach shows only with AI on and AI_COACH_ENABLED true (everyone) or leads (team leads and admins) (C1). */
export function coachOpenFor(config, ai, user) {
  if (!ai?.available) return false;
  const mode = config.coach?.mode;
  return mode === 'on' || (mode === 'leads' && user.role !== 'learner');
}

const utcDay = (at) => at.toISOString().slice(0, 10);

/** Coach requests this person has left today (UTC). */
export async function requestsLeft(db, userId, limit, at = new Date()) {
  const [row] = await db.query('SELECT used FROM coach_requests WHERE user_id = ? AND day = ?', [userId, utcDay(at)]);
  return Math.max(0, limit - Number(row?.used ?? 0));
}

/** Uses one of today's coach requests, or answers false when none is left. Atomic: concurrent requests cannot pass the limit. */
export async function useRequest(db, userId, limit, at = new Date()) {
  const day = utcDay(at);
  await db.query('INSERT IGNORE INTO coach_requests (user_id, day, used) VALUES (?, ?, 0)', [userId, day]);
  const result = await db.query('UPDATE coach_requests SET used = used + 1 WHERE user_id = ? AND day = ? AND used < ?', [userId, day, limit]);
  return result.affectedRows === 1;
}

/** Gives back a request that produced no answer (the AI failed or the budget stopped it). */
export const giveBackRequest = (db, userId, at = new Date()) =>
  db.query('UPDATE coach_requests SET used = used - 1 WHERE user_id = ? AND day = ? AND used > 0', [userId, utcDay(at)]);

const parseJson = (text, fallback) => {
  if (text === null || text === undefined) return fallback;
  try { return typeof text === 'string' ? JSON.parse(text) : text; } catch { return fallback; }
};

/**
 * An escalation as its learner sees it: the reply, when, and the replier's display name only (never an email; null
 * before a reply or once that account is gone).
 */
const learnerEscalation = (e) => ({
  id: e.id, status: e.status, reply: e.reply, repliedAt: e.replied_at,
  repliedBy: e.replied_at && e.replied_by_name ? { name: e.replied_by_name } : null,
});

/** Why a coach answer is not an answer: null (answered), 'not_covered' or 'watch_more' (D2). Older rows have no reason. */
const reasonOf = (row) => (row.covered ? null : row.reason ?? 'not_covered');

/** A message as its author sees it. Conflict flags are never shown to the learner (C4). */
function messageJson(row, escalation) {
  const base = { id: row.id, role: row.role, text: row.content, createdAt: row.created_at };
  if (row.role !== 'coach') return base;
  const reason = reasonOf(row);
  return {
    ...base,
    covered: Boolean(row.covered),
    reason,
    sources: parseJson(row.sources, []),
    canEscalate: reason === 'not_covered' && !escalation,
    escalation: escalation
      ? learnerEscalation(escalation)
      : null,
  };
}

/** The person's own history on a lesson, oldest first, with the replies to what they sent on. */
async function history(db, userId, lessonId) {
  const rows = await db.query(
    `SELECT * FROM (SELECT id, role, content, covered, reason, sources, created_at FROM coach_messages
       WHERE user_id = ? AND lesson_id = ? ORDER BY id DESC LIMIT ${HISTORY_SHOWN}) recent ORDER BY id`, [userId, lessonId]);
  const escalations = await db.query(
    `SELECT e.id, e.message_id, e.status, e.reply, e.replied_at, u.name AS replied_by_name FROM escalations e
     LEFT JOIN users u ON u.id = e.replied_by WHERE e.user_id = ? AND e.lesson_id = ? AND e.type = 'uncovered'`,
    [userId, lessonId]);
  const byMessage = new Map(escalations.map((e) => [e.message_id, e]));
  return rows.map((row) => messageJson(row, byMessage.get(row.id)));
}

/** GET /api/coach/lessons/:id: null when the person cannot open the lesson. */
export async function coachLesson(db, config, user, rawLessonId) {
  const lesson = await openLesson(db, user, rawLessonId);
  if (!lesson) return null;
  return {
    coach: {
      lessonId: lesson.lesson_id,
      mode: config.coach.mode,
      dailyLimit: config.coach.dailyLimit,
      remaining: await requestsLeft(db, user.id, config.coach.dailyLimit),
      questionMaxChars: QUESTION_MAX_CHARS,
      scope: await coachScope(db, user.id, lesson),
    },
    messages: await history(db, user.id, lesson.lesson_id),
  };
}

/** The question as stored and sent: a string of 1 to 1,000 characters after trimming, or an error message. */
export function cleanQuestion(raw) {
  if (typeof raw !== 'string') return { error: 'Write a question.' };
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return { error: 'Write a question.' };
  if (text.length > QUESTION_MAX_CHARS) return { error: `A question can be at most ${QUESTION_MAX_CHARS} characters.` };
  return { text };
}

/** Active leads of the lesson's team, except one person; if there are none, active admins (C4, as FR-TEAM-02). */
async function escalationRecipients(db, lessonId, exceptUserId) {
  const leads = await db.query(
    `SELECT DISTINCT u.id FROM lessons l JOIN courses c ON c.id = l.course_id
     JOIN team_members tm ON tm.team_id = c.team_id JOIN users u ON u.id = tm.user_id
     WHERE l.id = ? AND ${LEADS} AND u.status = 'active' AND u.id <> ? ORDER BY u.id`, [lessonId, exceptUserId]);
  if (leads.length) return leads.map((r) => r.id);
  const admins = await db.query("SELECT id FROM users WHERE role = 'admin' AND status = 'active' AND id <> ? ORDER BY id", [exceptUserId]);
  return admins.map((r) => r.id);
}

async function recordEscalation(tx, { userId, lessonId, versionId, messageId, type, question, answer }) {
  const result = await tx.query(
    'INSERT INTO escalations (user_id, lesson_id, lesson_version_id, message_id, type, question, answer) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [userId, lessonId, versionId, messageId, type, question, answer]);
  for (const to of await escalationRecipients(tx, lessonId, userId)) {
    await enqueue(tx, 'send_email', { kind: 'escalation', userId: to, escalationId: result.insertId });
  }
  return result.insertId;
}

/**
 * POST /api/coach/lessons/:id/ask. One synchronous call through the provider (budget stop and ai_usage logging
 * included). A request is used only when the coach answers: a budget stop or an AI failure gives it back.
 * D2: an SOP lesson whose SOP the person has not marked read is refused (409 read_first) before anything is used; in a
 * video lesson an answer found only in, or citing, a part not yet watched becomes the fixed WATCH_MORE sentence.
 */
export async function ask(db, { config, ai, now = () => new Date() }, user, rawLessonId, question) {
  const knowledge = await lessonKnowledge(db, user, rawLessonId, question);
  if (!knowledge) throw new CoachError(404, 'Not found.');
  if (knowledge.scope.kind === 'sop' && !knowledge.scope.read) throw new CoachError(409, READ_FIRST, 'read_first');
  const limit = config.coach.dailyLimit;
  const lessonId = knowledge.lessonId;
  const at = now();                       // one instant, so the request is used and given back on the same UTC day
  const hasSources = knowledge.sources.length + knowledge.later.length > 0;

  if (hasSources && await ai.budgetUsed(db)) throw new CoachError(503, COACH_BUDGET_USED);
  // Every stored question uses a request, also one answered without the AI, so storage cannot grow without limit.
  if (!(await useRequest(db, user.id, limit, at))) {
    throw new CoachError(429, `You have used today's ${limit} coach requests. Try again tomorrow, or ask your team lead.`);
  }

  let answer = { covered: false, reason: 'not_covered', answer: NOT_COVERED, sourceIds: [], conflict: false };
  if (hasSources) {
    const turns = (await db.query(
      `SELECT role, content FROM coach_messages WHERE user_id = ? AND lesson_id = ? ORDER BY id DESC LIMIT ${HISTORY_TURNS}`,
      [user.id, lessonId])).reverse();
    try {
      const data = await ai.structured({
        db,
        task: COACH_TASK,
        model: ai.models.default,
        instructions: COACH_INSTRUCTIONS,
        input: coachInput({ sources: knowledge.sources, later: laterForPrompt(knowledge.later), history: turns, question }),
        schemaName: 'coach_answer',
        schema: COACH_SCHEMA,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        validate: readAnswer,
      });
      const sourceIds = keepKnownSources(knowledge, data.sourceIds);
      const unwatched = new Set(knowledge.later.map((s) => s.id));
      const citesLater = Array.isArray(data.sourceIds) && data.sourceIds.some((id) => unwatched.has(id));
      // D2: covered later in the video (the model says so while there is unwatched video, or cites a part not yet
      // watched, or its answer repeats unwatched words): the fixed sentence only, nothing cited, never a conflict, never
      // sent on, so no unwatched text is shown or stored. With nothing unwatched, a "later" flag means nothing.
      const saysLater = data.later && knowledge.later.length > 0;
      const watchMore = { covered: false, reason: 'watch_more', answer: WATCH_MORE, sourceIds: [], conflict: false };
      if (saysLater || citesLater) {
        answer = watchMore;
      } else if (data.covered && sourceIds.length > 0 && leaksLater(data.answer, knowledge, question)) {
        answer = watchMore;
      } else if (data.covered && sourceIds.length > 0) {
        // An answer with no valid source is not covered (spec section 9). A not-covered answer is always the fixed
        // sentence, so the model's own words are never shown without a source.
        const types = new Set(knowledge.sources.filter((s) => sourceIds.includes(s.id)).map((s) => s.type));
        // A conflict needs two different kinds of cited source that can disagree (SOP, transcript, screenshot); a bare
        // flag, perhaps asked for by the question, records nothing.
        answer = { covered: true, reason: null, answer: data.answer || NOT_COVERED, sourceIds, conflict: data.conflict && types.size >= 2 };
      }
    } catch (err) {
      if (!(err instanceof AiError) || nothingBilled(err.outcome)) await giveBackRequest(db, user.id, at);
      if (err instanceof AiError) {
        if (err.outcome === 'budget') throw new CoachError(503, COACH_BUDGET_USED);
        throw new CoachError(503, err.outcome === 'quota' ? COACH_SERVICE_DOWN : COACH_UNAVAILABLE);
      }
      throw err;
    }
  }

  const cited = publicSources(knowledge.sources.filter((s) => answer.sourceIds.includes(s.id)));
  const ids = await db.transaction(async (tx) => {
    // The person's row, so concurrent answers cannot each record a conflict.
    if (answer.conflict) await tx.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    const asked = await tx.query(
      "INSERT INTO coach_messages (user_id, lesson_id, lesson_version_id, role, content) VALUES (?, ?, ?, 'learner', ?)",
      [user.id, lessonId, knowledge.versionId, question]);
    const answered = await tx.query(
      `INSERT INTO coach_messages (user_id, lesson_id, lesson_version_id, role, question_id, content, covered, reason, conflict, sources)
       VALUES (?, ?, ?, 'coach', ?, ?, ?, ?, ?, ?)`,
      [user.id, lessonId, knowledge.versionId, asked.insertId, answer.answer, answer.covered ? 1 : 0, answer.reason, answer.conflict ? 1 : 0, JSON.stringify(cited)]);
    // FR-AI-06: a disagreement in the material is recorded for the lead without asking the learner, at most one open
    // per person and lesson.
    if (answer.conflict) {
      const [open] = await tx.query(
        "SELECT 1 AS found FROM escalations WHERE user_id = ? AND lesson_id = ? AND type = 'conflict' AND status = 'open' LIMIT 1", [user.id, lessonId]);
      if (!open) {
        await recordEscalation(tx, {
          userId: user.id, lessonId, versionId: knowledge.versionId, messageId: answered.insertId, type: 'conflict', question, answer: answer.answer,
        });
      }
    }
    return { asked: asked.insertId, answered: answered.insertId };
  });
  const rows = await db.query('SELECT id, role, content, covered, reason, sources, created_at FROM coach_messages WHERE id IN (?, ?) ORDER BY id', [ids.asked, ids.answered]);
  return {
    question: messageJson(rows[0]),
    answer: messageJson(rows[1], null),
    remaining: await requestsLeft(db, user.id, limit, at),
  };
}

/** POST /api/coach/messages/:id/escalate: the person's own not-covered answer, once (FR-AI-05); never a "covered later" one (D2). */
export async function escalate(db, user, rawMessageId) {
  const id = /^\d+$/.test(String(rawMessageId ?? '')) ? Number(rawMessageId) : null;
  if (!id) throw new CoachError(404, 'Not found.');
  const [message] = await db.query(
    `SELECT a.id, a.lesson_id, a.lesson_version_id, a.covered, a.reason, a.content, q.content AS question
     FROM coach_messages a LEFT JOIN coach_messages q ON q.id = a.question_id
     WHERE a.id = ? AND a.user_id = ? AND a.role = 'coach'`, [id, user.id]);
  // Only an answer of a lesson the person can still open.
  if (!message || !(await openLesson(db, user, message.lesson_id))) throw new CoachError(404, 'Not found.');
  if (message.covered) throw new CoachError(409, 'The lesson material covers this question, so it cannot be sent to your team lead.');
  if (reasonOf(message) === 'watch_more') throw new CoachError(409, 'This is covered later in the video, so it is not sent to your team lead. Keep watching, then ask again.');
  try {
    const escalationId = await db.transaction((tx) => recordEscalation(tx, {
      userId: user.id, lessonId: message.lesson_id, versionId: message.lesson_version_id, messageId: message.id,
      type: 'uncovered', question: message.question ?? '', answer: message.content,
    }));
    const [row] = await db.query('SELECT id, status, reply, replied_at, NULL AS replied_by_name FROM escalations WHERE id = ?', [escalationId]);
    return learnerEscalation(row);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new CoachError(409, 'This question has already been sent to your team lead.');
    throw err;
  }
}

// ---- Escalations, for leads and admins (C4) ----

export const ESCALATION_STATUSES = ['open', 'answered', 'closed'];

/**
 * Admins see every escalation; a team lead those of courses of teams they lead (permissions.js), never their own (they
 * go to the other leads or the admins).
 */
const scope = (user) => (user.role === 'admin'
  ? { sql: '1 = 1', params: [] }
  : { sql: 'c.team_id IN (SELECT team_id FROM team_members WHERE user_id = ? AND is_lead = 1) AND e.user_id <> ?', params: [user.id, user.id] });

const escalationJson = (r) => ({
  id: r.id,
  type: r.type,
  status: r.status,
  question: r.question,
  answer: r.answer,
  learner: { id: r.user_id, name: r.learner_name, email: r.learner_email, status: r.learner_status },
  course: { id: r.course_id, title: r.course_title },
  lesson: { id: r.lesson_id, title: r.lesson_title },
  createdAt: r.created_at,
  reply: r.reply,
  repliedAt: r.replied_at,
  repliedBy: r.replied_by_name ?? null,
  note: r.note,
  closedAt: r.closed_at,
  closedBy: r.closed_by_name ?? null,
});

const ESCALATION_SELECT = `SELECT e.*, u.name AS learner_name, u.email AS learner_email, u.status AS learner_status,
    c.id AS course_id, c.title AS course_title, COALESCE(v.title, pv.title) AS lesson_title,
    rb.name AS replied_by_name, cb.name AS closed_by_name
  FROM escalations e JOIN users u ON u.id = e.user_id JOIN lessons l ON l.id = e.lesson_id JOIN courses c ON c.id = l.course_id
  LEFT JOIN lesson_versions v ON v.id = e.lesson_version_id LEFT JOIN lesson_versions pv ON pv.id = l.published_version_id
  LEFT JOIN users rb ON rb.id = e.replied_by LEFT JOIN users cb ON cb.id = e.closed_by`;
const LIST_LIMIT = 500;

/** GET /api/escalations: newest first, optionally one status; openCount is every open one in scope. */
export async function listEscalations(db, user, status) {
  const s = scope(user);
  const filter = status ? ' AND e.status = ?' : '';
  const rows = await db.query(`${ESCALATION_SELECT} WHERE ${s.sql}${filter} ORDER BY e.created_at DESC, e.id DESC LIMIT ${LIST_LIMIT}`,
    [...s.params, ...(status ? [status] : [])]);
  return { escalations: rows.map(escalationJson), openCount: await openEscalationCount(db, user) };
}

/** Open escalations in this person's scope: the sidebar's count, without the list. */
export async function openEscalationCount(db, user) {
  const s = scope(user);
  const [count] = await db.query(
    `SELECT COUNT(*) AS n FROM escalations e JOIN lessons l ON l.id = e.lesson_id JOIN courses c ON c.id = l.course_id
     WHERE ${s.sql} AND e.status = 'open'`, s.params);
  return Number(count.n);
}

async function oneEscalation(db, user, rawId) {
  if (!/^\d+$/.test(String(rawId ?? ''))) return null;
  const [row] = await db.query(`${ESCALATION_SELECT} WHERE e.id = ?`, [rawId]);
  if (!row || (user.role !== 'admin' && row.user_id === user.id)) return null;
  // The management rule, so a lead of another team gets 404 as for any content they may not manage.
  return (await contentAccess(db, user, 'lesson', row.lesson_id)) ? row : null;
}

/** POST /api/escalations/:id/reply: a not-covered question, once; the learner is emailed and sees it in the coach. */
export async function replyEscalation(db, user, rawId, text) {
  const found = await oneEscalation(db, user, rawId);
  if (!found) throw new CoachError(404, 'Not found.');
  if (found.type !== 'uncovered') throw new CoachError(409, 'A conflict is not sent to the learner. Close it with a note instead.');
  await db.transaction(async (tx) => {
    const [row] = await tx.query('SELECT status FROM escalations WHERE id = ? FOR UPDATE', [found.id]);
    if (row.status !== 'open') throw new CoachError(409, row.status === 'answered' ? 'This question has already been answered.' : 'This question is closed.');
    await tx.query("UPDATE escalations SET status = 'answered', reply = ?, replied_by = ?, replied_at = UTC_TIMESTAMP(3) WHERE id = ?", [text, user.id, found.id]);
    await enqueue(tx, 'send_email', { kind: 'escalation_reply', userId: found.user_id, escalationId: found.id });
    await audit(tx, user.id, 'escalation.reply', 'escalation', found.id, { lessonId: found.lesson_id, type: found.type });
  });
  return escalationJson(await oneEscalation(db, user, found.id));
}

/** POST /api/escalations/:id/close: open or answered, with an optional note the learner never sees. */
export async function closeEscalation(db, user, rawId, note) {
  const found = await oneEscalation(db, user, rawId);
  if (!found) throw new CoachError(404, 'Not found.');
  await db.transaction(async (tx) => {
    const [row] = await tx.query('SELECT status FROM escalations WHERE id = ? FOR UPDATE', [found.id]);
    if (row.status === 'closed') throw new CoachError(409, 'This question is already closed.');
    await tx.query("UPDATE escalations SET status = 'closed', note = ?, closed_by = ?, closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [note || null, user.id, found.id]);
    await audit(tx, user.id, 'escalation.close', 'escalation', found.id, { lessonId: found.lesson_id, type: found.type });
  });
  return escalationJson(await oneEscalation(db, user, found.id));
}

/** Reply or note text: a string of up to 2,000 characters after trimming; `required` refuses an empty one. */
export function cleanText(raw, { required }) {
  if (raw === undefined || raw === null) return required ? { error: 'Write a reply.' } : { text: '' };
  if (typeof raw !== 'string') return { error: 'The text could not be read.' };
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (required && !text) return { error: 'Write a reply.' };
  if (text.length > REPLY_MAX_CHARS) return { error: `The text can be at most ${REPLY_MAX_CHARS} characters.` };
  return { text };
}
