import { enqueue } from '../jobs.js';
import { audit } from './audit.js';
import { hasLiveInvite, issueToken } from './tokens.js';

const DUPLICATE = 'ER_DUP_ENTRY';

/** Creates the first admin's invitation when none exists. Returns what it did. */
export async function ensureBootstrapAdmin(db, config) {
  const email = config.bootstrapAdminEmail;
  if (!email) return 'skipped';
  const [{ n }] = await db.query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'");
  if (Number(n) > 0) return 'skipped';

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.query('SELECT id, role, status FROM users WHERE email = ?', [email]);
      let userId;
      let outcome;
      if (!existing) {
        const result = await tx.query("INSERT INTO users (email, role, status) VALUES (?, 'admin', 'invited')", [email]);
        userId = result.insertId;
        outcome = 'created';
      } else if (existing.role === 'admin' && existing.status === 'invited' && !(await hasLiveInvite(tx, existing.id))) {
        userId = existing.id;
        outcome = 'reinvited';
      } else {
        return 'skipped';
      }
      const token = await issueToken(tx, config.sessionSecret, userId, 'invite');
      await enqueue(tx, 'send_email', { kind: 'invite', userId, token });
      await audit(tx, null, 'bootstrap.invite', 'user', userId, {});
      return outcome;
    });
  } catch (err) {
    // Another process created the account a moment earlier.
    if (err.code === DUPLICATE) return 'skipped';
    throw err;
  }
}
