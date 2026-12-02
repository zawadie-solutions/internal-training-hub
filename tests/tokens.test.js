import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { consumeToken, hasLiveInvite, INVITE_HOURS, issueToken, peekToken, RESET_HOURS, revokeTokens } from '../server/services/tokens.js';
import { createUser } from './helpers/accounts.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
const secret = 'test-secret-test-secret-test-secret-1234';
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const hoursLeft = async (userId, type) => {
  const [row] = await scratch.db.query(
    'SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(3), expires_at) / 60 AS hours FROM auth_tokens WHERE user_id = ? AND type = ? AND used_at IS NULL',
    [userId, type]);
  return Number(row.hours);
};

describe('single-use tokens (FR-AUTH-01, FR-AUTH-03)', () => {
  test('lifetimes are 72 hours for an invite and 1 hour for a reset', async () => {
    expect(INVITE_HOURS).toBe(72);
    expect(RESET_HOURS).toBe(1);
    const user = await createUser(scratch.db, { status: 'invited' });
    await issueToken(scratch.db, secret, user.id, 'invite');
    expect(await hoursLeft(user.id, 'invite')).toBeGreaterThan(71.9);
    expect(await hoursLeft(user.id, 'invite')).toBeLessThanOrEqual(72);
    await issueToken(scratch.db, secret, user.id, 'reset');
    expect(await hoursLeft(user.id, 'reset')).toBeGreaterThan(0.9);
    expect(await hoursLeft(user.id, 'reset')).toBeLessThanOrEqual(1);
  });

  test('work once', async () => {
    const user = await createUser(scratch.db);
    const token = await issueToken(scratch.db, secret, user.id, 'reset');
    expect(await consumeToken(scratch.db, secret, 'reset', token)).toBe(user.id);
    expect(await consumeToken(scratch.db, secret, 'reset', token)).toBeNull();
  });

  test('only one of two simultaneous uses wins', async () => {
    const user = await createUser(scratch.db);
    const token = await issueToken(scratch.db, secret, user.id, 'reset');
    const results = await Promise.all([1, 2, 3].map(() => consumeToken(scratch.db, secret, 'reset', token)));
    expect(results.filter((id) => id === user.id)).toHaveLength(1);
  });

  test('do not work after they expire', async () => {
    const user = await createUser(scratch.db);
    const token = await issueToken(scratch.db, secret, user.id, 'invite');
    await scratch.db.query('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ?', [user.id]);
    expect(await peekToken(scratch.db, secret, 'invite', token)).toBeNull();
    expect(await consumeToken(scratch.db, secret, 'invite', token)).toBeNull();
  });

  test('an invite token cannot be used as a reset token', async () => {
    const user = await createUser(scratch.db);
    const token = await issueToken(scratch.db, secret, user.id, 'invite');
    expect(await consumeToken(scratch.db, secret, 'reset', token)).toBeNull();
  });

  test('a new token cancels the older one of the same type', async () => {
    const user = await createUser(scratch.db);
    const first = await issueToken(scratch.db, secret, user.id, 'invite');
    const second = await issueToken(scratch.db, secret, user.id, 'invite');
    expect(await consumeToken(scratch.db, secret, 'invite', first)).toBeNull();
    expect(await consumeToken(scratch.db, secret, 'invite', second)).toBe(user.id);
  });

  test('are stored only as hashes', async () => {
    const user = await createUser(scratch.db);
    const token = await issueToken(scratch.db, secret, user.id, 'reset');
    const rows = await scratch.db.query('SELECT token_hash FROM auth_tokens WHERE user_id = ?', [user.id]);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].token_hash).not.toContain(token);
  });

  test('peek shows who a live token belongs to without using it up', async () => {
    const user = await createUser(scratch.db, { email: 'peek@example.com', status: 'invited' });
    const token = await issueToken(scratch.db, secret, user.id, 'invite');
    expect(await peekToken(scratch.db, secret, 'invite', token)).toEqual({ id: user.id, email: 'peek@example.com' });
    expect(await peekToken(scratch.db, secret, 'invite', token)).not.toBeNull();
    expect(await peekToken(scratch.db, secret, 'invite', 'made-up')).toBeNull();
    expect(await peekToken(scratch.db, secret, 'invite', 42)).toBeNull();
  });

  test('revoking cancels every unused token; hasLiveInvite reflects it', async () => {
    const user = await createUser(scratch.db, { status: 'invited' });
    const token = await issueToken(scratch.db, secret, user.id, 'invite');
    expect(await hasLiveInvite(scratch.db, user.id)).toBe(true);
    await revokeTokens(scratch.db, user.id);
    expect(await hasLiveInvite(scratch.db, user.id)).toBe(false);
    expect(await consumeToken(scratch.db, secret, 'invite', token)).toBeNull();
  });
});
