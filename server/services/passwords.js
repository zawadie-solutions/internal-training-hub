import bcrypt from 'bcryptjs';

export const BCRYPT_COST = 12;
export const MIN_LENGTH = 12;
export const MAX_BYTES = 72; // bcrypt ignores everything after 72 bytes

/** Returns a message the user can act on, or null when the password is acceptable. */
export function checkPassword(password) {
  if (typeof password !== 'string' || [...password].length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (Buffer.byteLength(password) > MAX_BYTES) return `Use at most ${MAX_BYTES} bytes. Emoji and accented letters count as more than one.`;
  return null;
}

export const hashPassword = (password) => bcrypt.hash(password, BCRYPT_COST);

export async function verifyPassword(password, hash) {
  if (typeof password !== 'string' || Buffer.byteLength(password) > MAX_BYTES) return false;
  return bcrypt.compare(password, hash);
}

let nobody;
/** Spend the same time as a real check, so an unknown email cannot be told apart by speed. */
export async function verifyAgainstNobody(password) {
  nobody ??= await hashPassword('nobody has this password');
  await verifyPassword(String(password), nobody);
}
