import { hasLead } from '../services/handover.js';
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

/**
 * Job payload: { kind: 'invite' | 'reset', userId, token }. The worker clears the payload when the job ends.
 * The token goes after "#" so it is never sent to the server in a request.
 */
export function sendEmailHandler({ mailer, config }) {
  return async (payload, { db }) => {
    if (payload?.kind === 'review') return sendReviewRequest({ mailer, config }, payload, db);
    if (payload?.kind === 'handover') return sendHandover({ mailer, config }, payload, db);
    const message = Object.hasOwn(MESSAGES, payload?.kind) ? MESSAGES[payload.kind] : null;
    if (!message) throw new Error('send_email needs a known kind');
    const [user] = await db.query('SELECT email, status FROM users WHERE id = ?', [payload.userId]);
    // The person may have been deactivated, or already accepted, since the job was queued.
    if (!user || user.status !== message.status) return;
    const link = `${config.appUrl}/${message.path}#token=${encodeURIComponent(payload.token)}`;
    await mailer.send({ to: user.email, subject: message.subject, text: message.body(link) });
  };
}
