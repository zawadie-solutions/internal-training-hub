import { describe, expect, test } from 'vitest';
import { cleanName, isEmailDomainAllowed, normalizeEmail, toId } from '../server/validate.js';
import { hashToken, newToken } from '../server/security.js';

describe('validation', () => {
  test('emails are trimmed and lower-cased; bad ones are refused', () => {
    expect(normalizeEmail('  Ada@Zawadie.COM ')).toBe('ada@zawadie.com');
    for (const bad of ['', 'ada', 'ada@', '@zawadie.com', 'a b@zawadie.com', 'ada@zawadie', 42, null, undefined, `${'a'.repeat(250)}@x.com`]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });

  test('names are tidied and limited', () => {
    expect(cleanName('  Ada   Lovelace ')).toBe('Ada Lovelace');
    expect(cleanName('')).toBeNull();
    expect(cleanName('   ')).toBeNull();
    expect(cleanName('a'.repeat(121))).toBeNull();
    expect(cleanName('Ada\u0000')).toBeNull();
    expect(cleanName(7)).toBeNull();
  });

  test('ids are whole positive numbers only', () => {
    expect(toId('12')).toBe(12);
    expect(toId(7)).toBe(7);
    for (const bad of ['0', '-1', '1.5', '1e3', 'abc', '', null, undefined, '12; DROP TABLE users']) expect(toId(bad)).toBeNull();
  });

  test('an empty domain list allows every address', () => {
    expect(isEmailDomainAllowed('a@anywhere.org', [])).toBe(true);
    expect(isEmailDomainAllowed('a@zawadie.com', ['zawadie.com'])).toBe(true);
    expect(isEmailDomainAllowed('a@evil.com', ['zawadie.com'])).toBe(false);
  });
});

describe('tokens', () => {
  test('are random, URL safe and hashed with the secret', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(hashToken('secret-one', a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken('secret-one', a)).toBe(hashToken('secret-one', a));
    expect(hashToken('secret-two', a)).not.toBe(hashToken('secret-one', a));
  });
});
