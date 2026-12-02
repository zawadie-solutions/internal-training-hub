import { Router } from 'express';
import { enqueue } from '../jobs.js';
import { clearSessionCookie, requireAuth, setSessionCookie } from '../middleware/auth.js';
import { membershipsOf, publicUser } from '../services/accounts.js';
import { checkPassword, hashPassword, verifyAgainstNobody, verifyPassword } from '../services/passwords.js';
import { purgeOldWindows, rateLimit } from '../services/rateLimit.js';
import { consumeToken, issueToken, peekToken } from '../services/tokens.js';
import { cleanName, normalizeEmail } from '../validate.js';

const GENERIC_LOGIN_ERROR = 'Email or password is incorrect.';
const INVALID_LINK = 'This link is invalid or has expired.';
const RESET_MESSAGE = 'If that address has an account, a reset link is on its way.';
const MINUTES = 60;
const HOUR = 3600;

// Thrown inside a transaction to roll it back (the link is not used up) and answer INVALID_LINK.
class LinkRefused extends Error {}

export function authRouter({ db, config, sessions }) {
  const router = Router();
  const secret = config.sessionSecret;
  const byAddress = (req) => req.ip;
  const byEmail = (req) => normalizeEmail(req.body?.email);

  const loginLimits = [
    rateLimit(db, { name: 'login-ip', limit: 200, windowSeconds: 15 * MINUTES, by: byAddress }),
    rateLimit(db, { name: 'login-email', limit: 10, windowSeconds: 15 * MINUTES, by: byEmail }),
  ];
  const resetRequestLimits = [
    rateLimit(db, { name: 'reset-ip', limit: 20, windowSeconds: HOUR, by: byAddress }),
    rateLimit(db, { name: 'reset-email', limit: 3, windowSeconds: HOUR, by: byEmail }),
  ];
  const linkLimit = (name) => rateLimit(db, { name, limit: 30, windowSeconds: 15 * MINUTES, by: byAddress });

  router.post('/login', ...loginLimits, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const [user] = email
      ? await db.query("SELECT id, email, name, role, password_hash FROM users WHERE email = ? AND status = 'active'", [email])
      : [];
    let ok = false;
    if (user) ok = await verifyPassword(password, user.password_hash);
    else await verifyAgainstNobody(password);
    if (!ok) return res.status(401).json({ error: GENERIC_LOGIN_ERROR });

    // A fresh ID at every sign-in; whatever session the browser held is ended.
    if (req.sessionId) await sessions.destroy(req.sessionId);
    const { id, csrfToken } = await sessions.create(user.id);
    setSessionCookie(res, config, id);
    await Promise.all([sessions.purgeExpired(), purgeOldWindows(db)]);
    return res.json({ user: publicUser(user), csrfToken });
  });

  router.post('/logout', async (req, res) => {
    if (req.sessionId) await sessions.destroy(req.sessionId);
    clearSessionCookie(res, config);
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    const { user, csrfToken } = req.auth;
    res.json({ user, teams: await membershipsOf(db, user.id), csrfToken });
  });

  router.post('/token-check', linkLimit('token-check'), async (req, res) => {
    const type = req.body?.type;
    if (type !== 'invite' && type !== 'reset') return res.status(400).json({ error: 'Unknown link type.' });
    const owner = await peekToken(db, secret, type, req.body?.token);
    if (!owner) return res.json({ valid: false });
    return res.json(type === 'invite' ? { valid: true, email: owner.email } : { valid: true });
  });

  router.post('/accept-invite', linkLimit('accept-invite'), async (req, res) => {
    const name = cleanName(req.body?.name);
    const passwordError = checkPassword(req.body?.password);
    if (!name) return res.status(400).json({ error: 'Enter your name.' });
    if (passwordError) return res.status(400).json({ error: passwordError });

    // Hash first, then use the link and save the account in one transaction: a failure leaves the link usable.
    const passwordHash = await hashPassword(req.body.password);
    const accepted = await db.transaction(async (tx) => {
      const userId = await consumeToken(tx, secret, 'invite', req.body?.token);
      if (!userId) return false;
      const result = await tx.query(
        "UPDATE users SET name = ?, password_hash = ?, status = 'active' WHERE id = ? AND status = 'invited'",
        [name, passwordHash, userId],
      );
      if (!result.affectedRows) throw new LinkRefused();
      return true;
    }).catch((err) => {
      if (err instanceof LinkRefused) return false;
      throw err;
    });
    if (!accepted) return res.status(400).json({ error: INVALID_LINK });
    return res.status(204).end();
  });

  router.post('/reset-request', ...resetRequestLimits, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const [user] = email ? await db.query("SELECT id FROM users WHERE email = ? AND status = 'active'", [email]) : [];
    if (user) {
      const token = await issueToken(db, secret, user.id, 'reset');
      await enqueue(db, 'send_email', { kind: 'reset', userId: user.id, token });
    }
    res.status(202).json({ message: RESET_MESSAGE });
  });

  router.post('/reset', linkLimit('reset'), async (req, res) => {
    const passwordError = checkPassword(req.body?.password);
    if (passwordError) return res.status(400).json({ error: passwordError });
    // Hash first, then use the link, change the password and end every session in one transaction.
    const passwordHash = await hashPassword(req.body.password);
    const done = await db.transaction(async (tx) => {
      const userId = await consumeToken(tx, secret, 'reset', req.body?.token);
      if (!userId) return false;
      const result = await tx.query("UPDATE users SET password_hash = ? WHERE id = ? AND status = 'active'", [passwordHash, userId]);
      if (!result.affectedRows) throw new LinkRefused();
      await tx.query('DELETE FROM sessions WHERE user_id = ?', [userId]);
      return true;
    }).catch((err) => {
      if (err instanceof LinkRefused) return false;
      throw err;
    });
    if (!done) return res.status(400).json({ error: INVALID_LINK });
    return res.status(204).end();
  });

  return router;
}
