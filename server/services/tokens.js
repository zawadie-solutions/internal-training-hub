import { hashToken, newToken } from '../security.js';

export const INVITE_HOURS = 72;
export const RESET_HOURS = 1;
const LIFETIME_HOURS = { invite: INVITE_HOURS, reset: RESET_HOURS };
const usable = 'used_at IS NULL AND expires_at > UTC_TIMESTAMP(3)';
const looksLikeToken = (token) => typeof token === 'string' && token.length > 0 && token.length <= 200;

/** Returns the raw token to put in the link. Only its hash is stored. */
export async function issueToken(db, secret, userId, type) {
  const token = newToken();
  await db.query('UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND type = ? AND used_at IS NULL', [userId, type]);
  await db.query(
    `INSERT INTO auth_tokens (user_id, type, token_hash, expires_at)
     VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL ? HOUR)`,
    [userId, type, hashToken(secret, token), LIFETIME_HOURS[type]],
  );
  return token;
}

/** Uses the token up and returns the user id, or null. One UPDATE decides, so two requests cannot both win. */
export async function consumeToken(db, secret, type, token) {
  if (!looksLikeToken(token)) return null;
  const hash = hashToken(secret, token);
  const result = await db.query(
    `UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE token_hash = ? AND type = ? AND ${usable}`,
    [hash, type],
  );
  if (result.affectedRows !== 1) return null;
  const [row] = await db.query('SELECT user_id FROM auth_tokens WHERE token_hash = ?', [hash]);
  return row.user_id;
}

/** Who a live token belongs to, without using it. */
export async function peekToken(db, secret, type, token) {
  if (!looksLikeToken(token)) return null;
  const [row] = await db.query(
    `SELECT u.id, u.email FROM auth_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.type = ? AND t.used_at IS NULL AND t.expires_at > UTC_TIMESTAMP(3)`,
    [hashToken(secret, token), type],
  );
  return row ?? null;
}

export const revokeTokens = (db, userId) =>
  db.query('UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL', [userId]);

export async function hasLiveInvite(db, userId) {
  const rows = await db.query(`SELECT 1 FROM auth_tokens WHERE user_id = ? AND type = 'invite' AND ${usable} LIMIT 1`, [userId]);
  return rows.length > 0;
}
