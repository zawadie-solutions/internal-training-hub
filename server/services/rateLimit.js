import { createHash } from 'node:crypto';

const digest = (text) => createHash('sha256').update(text).digest('hex');

/** Counts one attempt in a fixed window. `part` is hashed, so no email address is stored. */
export async function hit(db, name, part, { limit, windowSeconds }, nowMs = Date.now()) {
  const windowMs = windowSeconds * 1000;
  const start = Math.floor(nowMs / windowMs) * windowMs;
  const key = `${name}:${digest(part)}`;
  await db.query(
    `INSERT INTO rate_limits (limit_key, window_start, request_count) VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE request_count = request_count + 1`,
    [key, new Date(start)],
  );
  const [row] = await db.query(
    'SELECT request_count FROM rate_limits WHERE limit_key = ? AND window_start = ?',
    [key, new Date(start)],
  );
  return {
    allowed: Number(row.request_count) <= limit,
    retryAfter: Math.max(1, Math.ceil((start + windowMs - nowMs) / 1000)),
  };
}

/** `by(req)` returns what to count by (an address, an email) or a falsy value to skip this limit. */
export function rateLimit(db, { name, limit, windowSeconds, by }) {
  return async (req, res, next) => {
    const part = by(req);
    if (!part) return next();
    const { allowed, retryAfter } = await hit(db, name, String(part), { limit, windowSeconds });
    if (allowed) return next();
    res.set('Retry-After', String(retryAfter));
    res.status(429).json({ error: 'Too many attempts. Try again later.' });
  };
}

export const purgeOldWindows = (db) =>
  db.query('DELETE FROM rate_limits WHERE window_start < UTC_TIMESTAMP(3) - INTERVAL 1 DAY');
