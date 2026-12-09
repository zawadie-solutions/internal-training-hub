const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

export function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return name.length >= 1 && name.length <= 120 && !/\p{C}/u.test(name) ? name : null;
}

export function toId(value) {
  const text = String(value);
  return /^[1-9]\d{0,14}$/.test(text) ? Number(text) : null;
}

/** The ids as numbers, or null when this is not a list of at most 100 distinct ids. */
export function toIdList(value) {
  if (!Array.isArray(value) || value.length > 100) return null;
  const ids = value.map(toId);
  return ids.every(Boolean) && new Set(ids).size === ids.length ? ids : null;
}

export const isEmailDomainAllowed = (email, domains) => domains.length === 0 || domains.includes(email.split('@')[1]);
