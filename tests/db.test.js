import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDb } from '../server/db.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await scratch.db.query('CREATE TABLE things (name VARCHAR(20) NOT NULL) ENGINE=InnoDB');
});
afterAll(async () => { await scratch?.drop(); });

describe('transactions', () => {
  test('commit what the work did and return its value', async () => {
    const value = await scratch.db.transaction(async (tx) => {
      await tx.query("INSERT INTO things (name) VALUES ('kept')");
      return 42;
    });
    expect(value).toBe(42);
    expect(await scratch.db.query("SELECT name FROM things WHERE name = 'kept'")).toHaveLength(1);
  });

  test('roll everything back when the work throws', async () => {
    await expect(
      scratch.db.transaction(async (tx) => {
        await tx.query("INSERT INTO things (name) VALUES ('lost')");
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await scratch.db.query("SELECT name FROM things WHERE name = 'lost'")).toHaveLength(0);
  });
});

describe('prepared statements', () => {
  test('stay bounded on the server, however many different statements are asked for', async () => {
    // One connection, so that its own counters tell how many statements the server holds open for it.
    const db = createDb(scratch.dbConfig, { connectionLimit: 1 });
    try {
      expect(db.pool.pool.config.connectionConfig.maxPreparedStatements).toBe(100);
      // An IN list of another length is another statement.
      for (let length = 1; length <= 150; length += 1) {
        await db.query(`SELECT name FROM things WHERE name IN (${Array(length).fill('?').join(',')})`, Array(length).fill('x'));
      }
      const [rows] = await db.pool.query("SHOW SESSION STATUS WHERE Variable_name IN ('Com_stmt_prepare', 'Com_stmt_close')");
      const count = Object.fromEntries(rows.map((row) => [row.Variable_name, Number(row.Value)]));
      expect(count.Com_stmt_prepare).toBe(150);
      expect(count.Com_stmt_prepare - count.Com_stmt_close).toBeLessThanOrEqual(100);
    } finally {
      await db.close();
    }
  });
});
