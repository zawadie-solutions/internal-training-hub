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

/**
 * Job payload: { kind: 'invite' | 'reset', userId, token }. The worker clears the payload when the job ends.
 * The token goes after "#" so it is never sent to the server in a request.
 */
export function sendEmailHandler({ mailer, config }) {
  return async (payload, { db }) => {
    const message = Object.hasOwn(MESSAGES, payload?.kind) ? MESSAGES[payload.kind] : null;
    if (!message) throw new Error('send_email needs a known kind');
    const [user] = await db.query('SELECT email, status FROM users WHERE id = ?', [payload.userId]);
    // The person may have been deactivated, or already accepted, since the job was queued.
    if (!user || user.status !== message.status) return;
    const link = `${config.appUrl}/${message.path}#token=${encodeURIComponent(payload.token)}`;
    await mailer.send({ to: user.email, subject: message.subject, text: message.body(link) });
  };
}
