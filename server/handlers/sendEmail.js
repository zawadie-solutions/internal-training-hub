import { BUDGET_ALERT_LEVELS, monthSpend, percentUsed, spendSettings, utcMonth } from '../ai/budget.js';
import { hasLead } from '../services/handover.js';
import { openLesson } from '../services/learning.js';
import { contentAccess } from '../services/permissions.js';
import { INVITE_HOURS, RESET_HOURS } from '../services/tokens.js';

const MESSAGES = {
  invite: {
    status: 'invited',
    path: 'invite',
    subject: 'You are invited to the Zawadie Internal Training Hub',
    body: (link) =>
      `Hello,\n\nYou have been invited to the Zawadie Internal Training Hub. Choose your password within ${INVITE_HOURS} hours:\n\n${link}\n\nIf you were not expecting this, ignore this email.`,
  },
  reset: {
    status: 'active',
    path: 'reset',
    subject: 'Reset your Zawadie Internal Training Hub password',
    body: (link) =>
      `Hello,\n\nUse this link to choose a new password. It works once and expires in ${RESET_HOURS} hour:\n\n${link}\n\nIf you did not ask for this, ignore this email; your password has not changed.`,
  },
};

/** Job payload: { kind: 'review', userId, versionId, submittedBy }. Everything is read again at send time. */
async function sendReviewRequest({ mailer, config }, payload, db) {
  const [user] = await db.query("SELECT id, email, role FROM users WHERE id = ? AND status = 'active'", [payload.userId]);
  // Skip if the person may no longer review it, or the review is already over.
  const access = user ? await contentAccess(db, user, 'version', payload.versionId) : null;
  if (!access || access.versionStatus !== 'in_review') return;
  const [row] = await db.query(
    `SELECT v.title, c.title AS course FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id
     JOIN courses c ON c.id = l.course_id WHERE v.id = ?`, [payload.versionId]);
  const [author] = await db.query('SELECT name FROM users WHERE id = ?', [payload.submittedBy]);
  await mailer.send({
    to: user.email,
    subject: 'A lesson is waiting for your review',
    text: `Hello,\n\n${author?.name || 'A team lead'} submitted the lesson "${row.title}" in the course "${row.course}" for review.\n\nOpen it to publish it, or to return it to draft with a comment:\n\n${config.appUrl}/manage/lessons/${access.lessonId}`,
  });
}

/** Job payload: { kind: 'handover', userId, teamId }. A lead may have been appointed since the job was queued. */
async function sendHandover({ mailer, config }, payload, db) {
  const [user] = await db.query("SELECT email FROM users WHERE id = ? AND role = 'admin' AND status = 'active'", [payload.userId]);
  const [team] = await db.query('SELECT id, name FROM teams WHERE id = ?', [payload.teamId]);
  if (!user || !team || (await hasLead(db, team.id))) return;
  await mailer.send({
    to: user.email,
    subject: 'A team has no lead',
    text: `Hello,\n\nThe team "${team.name}" has no lead.\n\nIts courses, bundles and assignments are unchanged. Appoint a new lead under Teams, Manage members:\n\n${config.appUrl}/teams`,
  });
}

const usd = (value) => `$${value.toFixed(2)}`;

/**
 * Job payload: { kind: 'ai_budget', userId, month, level } (plan 2026-12-10, C6). Skipped when the person is no longer
 * an active admin, the month is over, or the budget was removed or raised so the level is no longer reached.
 */
async function sendBudgetAlert({ mailer, config }, payload, db) {
  const spend = spendSettings(config);
  const now = new Date();
  if (!BUDGET_ALERT_LEVELS.includes(payload.level)) return;
  if (!spend.monthlyBudgetUsd || payload.month !== utcMonth(now).month) return;
  const [user] = await db.query("SELECT email FROM users WHERE id = ? AND role = 'admin' AND status = 'active'", [payload.userId]);
  if (!user) return;
  const spent = await monthSpend(db, spend, now);
  const percent = percentUsed(spent, spend.monthlyBudgetUsd);
  if (percent < payload.level) return;
  const used = payload.level >= 100;
  const monthName = now.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const next = used
    ? 'All AI work is stopped until the month ends: AI quiz and checkpoint drafts fail with the reason, and leads write them by hand; the coach is unavailable; checkpoint answers cannot be checked, and learners are told to try again later. Videos, documents and quizzes keep working. To resume sooner, raise AI_MONTHLY_BUDGET_USD in the app settings.'
    : 'When it reaches 100%, all AI work stops until the month ends (AI drafts, the coach and checkpoint feedback). Videos, documents and quizzes keep working.';
  await mailer.send({
    to: user.email,
    subject: used ? 'The AI budget for this month is used up' : `AI spend has reached ${payload.level}% of the monthly budget`,
    text: `Hello,\n\nThe estimated AI spend for ${monthName} (UTC) is ${usd(spent)} of the ${usd(spend.monthlyBudgetUsd)} monthly budget (${percent}%).\n\n${next}\n\nSee AI usage:\n\n${config.appUrl}/settings/ai-usage`,
  });
}

/** Escalation text in a plain-text email: kept as written, on its own indented lines so it reads as a quotation. */
const quoted = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => `  ${line}`).join('\n');

async function escalationRow(db, id) {
  const [row] = await db.query(
    `SELECT e.id, e.type, e.status, e.question, e.answer, e.reply, e.lesson_id, e.user_id, u.name AS learner,
       c.title AS course, COALESCE(v.title, pv.title) AS lesson
     FROM escalations e JOIN users u ON u.id = e.user_id JOIN lessons l ON l.id = e.lesson_id JOIN courses c ON c.id = l.course_id
     LEFT JOIN lesson_versions v ON v.id = e.lesson_version_id LEFT JOIN lesson_versions pv ON pv.id = l.published_version_id
     WHERE e.id = ?`, [id]);
  return row ?? null;
}

/**
 * Job payload: { kind: 'escalation', userId, escalationId } (plan 2026-12-10, C4; FR-AI-05, FR-AI-06). Skipped when the
 * person is no longer active, may no longer manage the lesson, or the question is no longer open.
 */
async function sendEscalation({ mailer, config }, payload, db) {
  const [user] = await db.query("SELECT id, email, role FROM users WHERE id = ? AND status = 'active'", [payload.userId]);
  const row = user ? await escalationRow(db, payload.escalationId) : null;
  if (!row || row.status !== 'open' || !(await contentAccess(db, user, 'lesson', row.lesson_id))) return;
  const where = `the lesson "${row.lesson}" in the course "${row.course}"`;
  const text = row.type === 'conflict'
    ? `Hello,\n\nWhile answering ${row.learner || 'a learner'} about ${where}, the AI coach found that the lesson material disagrees with itself. The coach followed the SOP.\n\nQuestion:\n${quoted(row.question)}\n\nCoach's answer:\n${quoted(row.answer)}\n\nCheck the material, then close the question with a note:\n\n${config.appUrl}/questions`
    : `Hello,\n\n${row.learner || 'A learner'} asked the AI coach a question about ${where} that the lesson material does not cover:\n\n${quoted(row.question)}\n\nReply on the Questions page; the learner sees your reply in the coach and by email:\n\n${config.appUrl}/questions`;
  await mailer.send({
    to: user.email,
    subject: row.type === 'conflict' ? 'The AI coach found a conflict in a lesson' : 'A learner has a question for you',
    text,
  });
}

/** Job payload: { kind: 'escalation_reply', userId, escalationId }. Skipped when the learner is no longer active or can no longer open the lesson. */
async function sendEscalationReply({ mailer, config }, payload, db) {
  const [user] = await db.query("SELECT id, email, role FROM users WHERE id = ? AND status = 'active'", [payload.userId]);
  const row = user ? await escalationRow(db, payload.escalationId) : null;
  if (!row || row.user_id !== payload.userId || row.type !== 'uncovered' || !row.reply) return;
  // Only to someone who can still open the lesson (the learner rule).
  if (!(await openLesson(db, user, row.lesson_id))) return;
  await mailer.send({
    to: user.email,
    subject: 'Your team lead replied to your question',
    text: `Hello,\n\nYour team lead replied to the question you asked about the lesson "${row.lesson}" in the course "${row.course}".\n\nYour question:\n${quoted(row.question)}\n\nReply:\n${quoted(row.reply)}\n\nOpen the lesson:\n\n${config.appUrl}/lessons/${row.lesson_id}`,
  });
}

/**
 * Job payload: { kind: 'invite' | 'reset', userId, token }. The worker clears the payload when the job ends.
 * The token goes after "#" so it is never sent to the server in a request.
 */
export function sendEmailHandler({ mailer, config }) {
  return async (payload, { db }) => {
    if (payload?.kind === 'review') return sendReviewRequest({ mailer, config }, payload, db);
    if (payload?.kind === 'handover') return sendHandover({ mailer, config }, payload, db);
    if (payload?.kind === 'ai_budget') return sendBudgetAlert({ mailer, config }, payload, db);
    if (payload?.kind === 'escalation') return sendEscalation({ mailer, config }, payload, db);
    if (payload?.kind === 'escalation_reply') return sendEscalationReply({ mailer, config }, payload, db);
    const message = Object.hasOwn(MESSAGES, payload?.kind) ? MESSAGES[payload.kind] : null;
    if (!message) throw new Error('send_email needs a known kind');
    const [user] = await db.query('SELECT email, status FROM users WHERE id = ?', [payload.userId]);
    // The person may have been deactivated, or already accepted, since the job was queued.
    if (!user || user.status !== message.status) return;
    const link = `${config.appUrl}/${message.path}#token=${encodeURIComponent(payload.token)}`;
    await mailer.send({ to: user.email, subject: message.subject, text: message.body(link) });
  };
}
