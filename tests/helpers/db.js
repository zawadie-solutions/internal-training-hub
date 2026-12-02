import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { createDb } from '../../server/db.js';

/** A new empty database for one test file, dropped afterwards. */
export async function createScratchDb() {
  const raw = process.env.TEST_DB_URL;
  if (!raw) throw new Error('Set TEST_DB_URL (mysql://user:password@host:3306) to run the database tests.');
  const url = new URL(raw);
  const server = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
  const database = `ith_test_${randomBytes(6).toString('hex')}`;
  const admin = await mysql.createConnection(server);
  await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
  await admin.end();

  const dbConfig = { ...server, database };
  const db = createDb(dbConfig);
  return {
    db,
    dbConfig,
    async drop() {
      await db.close();
      const cleanup = await mysql.createConnection(server);
      await cleanup.query(`DROP DATABASE IF EXISTS \`${database}\``);
      await cleanup.end();
    },
  };
}
