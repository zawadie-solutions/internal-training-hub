import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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
