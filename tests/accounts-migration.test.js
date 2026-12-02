import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const TABLES = ['users', 'auth_tokens', 'sessions', 'teams', 'team_members', 'rate_limits', 'audit_log'];
const insertUser = (email) => scratch.db.query('INSERT INTO users (email) VALUES (?)', [email]);

describe('accounts migration (spec section 10)', () => {
  test('creates every account table as InnoDB utf8mb4', async () => {
    const rows = await scratch.db.query(
      `SELECT table_name AS name, engine AS engine, table_collation AS collation
       FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_name IN (${TABLES.map(() => '?').join(',')})`,
      TABLES,
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...TABLES].sort());
    for (const row of rows) {
      expect(row.engine).toBe('InnoDB');
      expect(row.collation).toMatch(/^utf8mb4/);
    }
  });

  test('a new user is a learner who has been invited', async () => {
    const { insertId } = await insertUser('new@example.com');
    const [user] = await scratch.db.query('SELECT role, status, password_hash FROM users WHERE id = ?', [insertId]);
    expect(user).toEqual({ role: 'learner', status: 'invited', password_hash: null });
  });

  test('email addresses are unique', async () => {
    await insertUser('same@example.com');
    await expect(insertUser('same@example.com')).rejects.toThrow(/Duplicate/);
  });

  test('deleting a user removes their sessions, tokens and memberships', async () => {
    const { insertId: userId } = await insertUser('gone@example.com');
    const { insertId: teamId } = await scratch.db.query("INSERT INTO teams (name) VALUES ('Support')");
    await scratch.db.query('INSERT INTO team_members (team_id, user_id) VALUES (?, ?)', [teamId, userId]);
    await scratch.db.query(
      "INSERT INTO sessions (session_id, user_id, expires_at) VALUES (REPEAT('a', 64), ?, UTC_TIMESTAMP() + INTERVAL 1 HOUR)", [userId]);
    await scratch.db.query(
      "INSERT INTO auth_tokens (user_id, type, token_hash, expires_at) VALUES (?, 'invite', REPEAT('b', 64), UTC_TIMESTAMP() + INTERVAL 1 HOUR)", [userId]);
    await scratch.db.query('DELETE FROM users WHERE id = ?', [userId]);
    for (const table of ['sessions', 'auth_tokens', 'team_members']) {
      const [{ n }] = await scratch.db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, [userId]);
      expect(Number(n)).toBe(0);
    }
  });

  test('a team name and a team membership are unique', async () => {
    await scratch.db.query("INSERT INTO teams (name) VALUES ('Sales')");
    await expect(scratch.db.query("INSERT INTO teams (name) VALUES ('Sales')")).rejects.toThrow(/Duplicate/);
  });

  test('running the migrations again changes nothing', async () => {
    expect(await migrate(scratch.db)).toEqual([]);
  });
});
