import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_ROOT } from './config.js';

export const MIGRATIONS_DIR = path.join(APP_ROOT, 'migrations');

const statementsOf = (sql) =>
  sql
    .replace(/^\s*--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Applies each NNN_name.sql file that has not run yet. MySQL cannot roll back
 * table changes, so write statements that can be repeated (IF NOT EXISTS).
 */
export async function migrate(db, dir = MIGRATIONS_DIR) {
  const connection = await db.pool.getConnection();
  const lock = "CONCAT(DATABASE(), ':migrate')";
  try {
    const [[{ locked }]] = await connection.query(`SELECT GET_LOCK(${lock}, 30) AS locked`);
    if (Number(locked) !== 1) throw new Error('Another migration is still running.');
    try {
      await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name VARCHAR(191) NOT NULL PRIMARY KEY,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      const [rows] = await connection.query('SELECT name FROM schema_migrations');
      const done = new Set(rows.map((r) => r.name));
      const files = (await readdir(dir)).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort();

      const applied = [];
      for (const file of files) {
        if (done.has(file)) continue;
        try {
          for (const statement of statementsOf(await readFile(path.join(dir, file), 'utf8'))) {
            await connection.query(statement);
          }
        } catch (err) {
          throw new Error(`Migration ${file} failed: ${err.message}`);
        }
        await connection.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
        applied.push(file);
      }
      return applied;
    } finally {
      await connection.query(`SELECT RELEASE_LOCK(${lock})`);
    }
  } finally {
    connection.release();
  }
}
