import { describe, expect, test } from 'vitest';
import { checkPassword, hashPassword, verifyAgainstNobody, verifyPassword } from '../server/services/passwords.js';

describe('passwords (FR-AUTH-02)', () => {
  test('need at least 12 characters', () => {
    expect(checkPassword('elevenchars')).toMatch(/12 characters/);
    expect(checkPassword('twelve chars')).toBeNull();
    expect(checkPassword(undefined)).toMatch(/12 characters/);
  });

  test('are refused above bcrypt\'s 72 byte limit', () => {
    expect(checkPassword('a'.repeat(72))).toBeNull();
    expect(checkPassword('a'.repeat(73))).toMatch(/72/);
    // 19 emoji are only 19 characters but 76 bytes.
    expect(checkPassword('😀'.repeat(19))).toMatch(/72/);
  });

  test('are stored as bcrypt hashes with cost 12 and verify', async () => {
    const hash = await hashPassword('a long enough password');
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(hash).not.toContain('a long enough password');
    expect(await verifyPassword('a long enough password', hash)).toBe(true);
    expect(await verifyPassword('another password!!', hash)).toBe(false);
  }, 15_000);

  test('a password over 72 bytes never verifies, even if its first 72 bytes match', async () => {
    const hash = await hashPassword('a'.repeat(72));
    expect(await verifyPassword('a'.repeat(73), hash)).toBe(false);
  }, 15_000);

  test('a check against nobody takes the same path and resolves', async () => {
    await expect(verifyAgainstNobody('anything at all')).resolves.toBeUndefined();
  }, 15_000);
});
