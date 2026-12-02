import { timingSafeEqual } from 'node:crypto';

export const COOKIE_NAME = 'ith_sid';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Public endpoints have no session yet, so there is no token to check. Logout is here too: a second tab's sign-in
// replaces the shared cookie's session, so the first tab holds a stale token and must still be able to sign out.
// A forced logout is harmless, and the Origin check and SameSite=Lax still apply.
const NO_TOKEN_NEEDED = new Set(['/auth/login', '/auth/logout', '/auth/accept-invite', '/auth/reset-request', '/auth/reset', '/auth/token-check']);

export function readCookie(header = '', name) {
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

// No Max-Age: the cookie lasts until the browser closes, and the server enforces the 8 hour idle expiry.
const cookieOptions = (config) => ({ httpOnly: true, secure: config.production || config.appUrl.startsWith('https://'), sameSite: 'lax', path: '/' });
export const setSessionCookie = (res, config, id) => res.cookie(COOKIE_NAME, id, cookieOptions(config));
export const clearSessionCookie = (res, config) => res.clearCookie(COOKIE_NAME, cookieOptions(config));

/** Sets req.sessionId (the raw cookie value or null) and req.auth ({ user, csrfToken } or null). */
export function loadSession({ sessions }) {
  return async (req, _res, next) => {
    req.sessionId = readCookie(req.headers.cookie, COOKIE_NAME);
    req.auth = req.sessionId ? await sessions.load(req.sessionId) : null;
    next();
  };
}

const unverified = (res) => res.status(403).json({ error: 'The request could not be verified. Reload the page and try again.' });

/** A browser that sends an Origin header for a change must send ours. */
export const verifyOrigin = (config) => (req, res, next) => {
  const origin = req.get('origin');
  if (SAFE_METHODS.has(req.method) || !origin || config.allowedOrigins.includes(origin)) return next();
  return unverified(res);
};

/** Signed-in changes must carry the token the sign-in response gave the page. */
export function verifyCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method) || !req.auth || NO_TOKEN_NEEDED.has(req.path)) return next();
  const sent = Buffer.from(String(req.get('x-csrf-token') ?? ''));
  const expected = Buffer.from(req.auth.csrfToken);
  if (sent.length === expected.length && timingSafeEqual(sent, expected)) return next();
  return unverified(res);
}

export function requireAuth(req, res, next) {
  if (req.auth) return next();
  return res.status(401).json({ error: 'Sign in to continue.' });
}

export const requireRole = (...roles) => (req, res, next) => {
  if (roles.includes(req.auth.user.role)) return next();
  return res.status(403).json({ error: 'You do not have access to this.' });
};
