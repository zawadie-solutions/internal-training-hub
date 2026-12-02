import { hashToken, newToken } from '../security.js';

export const IDLE_SECONDS = 8 * 3600;
// Sessions are written to at most once a minute while in use.
const TOUCH_EVERY_SECONDS = 60;

export function createSessions({ db, secret }) {
  const idHash = (raw) => hashToken(secret, raw);

  return {
    /** The returned id goes in the cookie; the table keeps only its hash. */
    async create(userId) {
      const id = newToken();
      const csrfToken = newToken();
      await db.query(
        `INSERT INTO sessions (session_id, user_id, data, expires_at)
         VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL ? SECOND)`,
        [idHash(id), userId, JSON.stringify({ csrfToken }), IDLE_SECONDS],
      );
      return { id, csrfToken };
    },

    /** The signed-in user, or null. The user is read fresh, so a role change or deactivation applies at once. */
    async load(raw) {
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 100) return null;
      const hash = idHash(raw);
      const [row] = await db.query(
        `SELECT s.data, u.id, u.email, u.name, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.session_id = ? AND s.expires_at > UTC_TIMESTAMP(3) AND u.status = 'active'`,
        [hash],
      );
      if (!row) return null;
      await db.query(
        `UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) + INTERVAL ? SECOND
         WHERE session_id = ? AND expires_at < UTC_TIMESTAMP(3) + INTERVAL ? SECOND`,
        [IDLE_SECONDS, hash, IDLE_SECONDS - TOUCH_EVERY_SECONDS],
      );
      return {
        user: { id: row.id, email: row.email, name: row.name, role: row.role },
        csrfToken: JSON.parse(row.data).csrfToken,
      };
    },

    async destroy(raw) {
      if (typeof raw === 'string') await db.query('DELETE FROM sessions WHERE session_id = ?', [idHash(raw)]);
    },

    destroyAllForUser: (userId) => db.query('DELETE FROM sessions WHERE user_id = ?', [userId]),

    purgeExpired: () => db.query('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP(3)'),
  };
}
