import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { ensureBootstrapAdmin } from '../server/services/bootstrap.js';
import { consumeToken } from '../server/services/tokens.js';
import { createUser, queuedEmails } from './helpers/accounts.js';
import { testConfig } from './helpers/config.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
const config = testConfig({ bootstrapAdminEmail: 'first.admin@zawadie.com' });
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });
beforeEach(async () => {
  await scratch.db.query('DELETE FROM jobs');
  await scratch.db.query('DELETE FROM users');
});

describe('first admin (FR-AUTH-04)', () => {
  test('does nothing when BOOTSTRAP_ADMIN_EMAIL is not set', async () => {
    expect(await ensureBootstrapAdmin(scratch.db, testConfig())).toBe('skipped');
    expect(await scratch.db.query('SELECT id FROM users')).toHaveLength(0);
  });

  test('invites the first admin when no admin exists', async () => {
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('created');
    const [user] = await scratch.db.query('SELECT email, role, status, password_hash FROM users');
    expect(user).toEqual({ email: 'first.admin@zawadie.com', role: 'admin', status: 'invited', password_hash: null });
    const emails = await queuedEmails(scratch.db);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ kind: 'invite' });
    const [{ n }] = await scratch.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'bootstrap.invite'");
    expect(Number(n)).toBe(1);
  });

  test('the invite works once and makes a usable account', async () => {
    await ensureBootstrapAdmin(scratch.db, config);
    const [{ token, userId }] = await queuedEmails(scratch.db);
    expect(await consumeToken(scratch.db, config.sessionSecret, 'invite', token)).toBe(userId);
  });

  test('does not send again while the invite is still valid (the host restarts the app often)', async () => {
    await ensureBootstrapAdmin(scratch.db, config);
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('skipped');
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('skipped');
    expect(await queuedEmails(scratch.db)).toHaveLength(1);
  });

  test('sends a fresh invite when the first one expired unused, and cancels the old one', async () => {
    await ensureBootstrapAdmin(scratch.db, config);
    const [{ token: oldToken }] = await queuedEmails(scratch.db);
    await scratch.db.query('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND');
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('reinvited');
    const emails = await queuedEmails(scratch.db);
    expect(emails).toHaveLength(2);
    expect(emails[1].token).not.toBe(oldToken);
    expect(await scratch.db.query('SELECT id FROM users')).toHaveLength(1);
  });

  test('does nothing once an active admin exists', async () => {
    await createUser(scratch.db, { role: 'admin', status: 'active' });
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('skipped');
    expect(await queuedEmails(scratch.db)).toHaveLength(0);
  });

  test('leaves a deactivated person alone', async () => {
    await createUser(scratch.db, { email: 'first.admin@zawadie.com', role: 'admin', status: 'deactivated' });
    expect(await ensureBootstrapAdmin(scratch.db, config)).toBe('skipped');
  });

  test('two app processes starting together create one account', async () => {
    const results = await Promise.all([ensureBootstrapAdmin(scratch.db, config), ensureBootstrapAdmin(scratch.db, config)]);
    expect(results.filter((r) => r === 'created')).toHaveLength(1);
    expect(await scratch.db.query('SELECT id FROM users')).toHaveLength(1);
  });
});
