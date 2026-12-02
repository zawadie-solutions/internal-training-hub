# M1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployed skeleton of the Internal Training Hub: configuration, migrations, health check, job queue, cron worker, upload folder and a built React shell on Hostinger.

**Architecture:** One Express app serves a JSON API under `/api` and the built React files. One MySQL database holds data and the job queue. A separate script, run by hPanel cron, processes jobs and exits.

**Tech Stack:** Node.js 22, Express 5, JavaScript (ES modules), mysql2, helmet, React 19, Vite 8, Tailwind CSS 4, Vitest 5, Supertest 7.

The code below has not been run yet. Run each test as written and fix what fails before moving on.

## Global Constraints

- "Runtime: Node.js 22 LTS, one Node.js site." "Backend: Express, JavaScript, JSON REST API under `/api`."
- "No Python, PostgreSQL, MongoDB, Redis, Docker, server-side rendering, WebSockets or always-running workers."
- "Every request finishes within 120 seconds. Long work goes to a cron job."
- "Keep database connection pools small."
- "Uploads must be stored outside the deployed build folder."
- "All configuration comes from environment variables; commit only `.env.example` with empty secrets. The app must fail at startup with a clear message if a required value is missing."
- "One MySQL / MariaDB database (InnoDB), `mysql2` with parameterised queries", `utf8mb4`, `created_at`, `updated_at`, all times in UTC.
- "One script, `scripts/worker.js` ... claims jobs with an atomic update, works for at most 4 minutes, retries up to 5 times with increasing delay, recovers stale locks, and exits."
- Never commit secrets. Never log secrets or tokens.
- Do not start M2 until M1 tests pass and the developer has reviewed it.

## Before task 1

- This folder is the repository (roadmap D1, remote `zawadie-solutions/internal-training-hub`). All paths below are relative to its root.
- A local MySQL or MariaDB server is running (XAMPP's MariaDB works).
- Tests use `TEST_DB_URL`, an account that may create and drop databases. In PowerShell: `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"`.

## File Structure

| File | Responsibility |
| --- | --- |
| `server/config.js` | Read and validate environment variables |
| `server/db.js` | Connection pool |
| `server/migrate.js`, `migrations/` | Apply numbered SQL files once |
| `server/storage.js` | Upload folder and its marker file |
| `server/app.js`, `server/routes/health.js` | Express app, security headers, health, static files |
| `server/index.js` | Start the web app |
| `server/jobs.js` | Job queue operations |
| `server/worker.js`, `scripts/worker.js` | One cron run |
| `scripts/migrate.js` | Run migrations by hand |
| `client/` | React shell |

---

### Task 1: Project and configuration

**Files:**
- Create: `package.json`, `.gitignore`, `.env.example`, `vitest.config.js`, `server/config.js`
- Test: `tests/config.test.js`

**Interfaces:**
- Produces: `loadConfig(env = process.env, appRoot = APP_ROOT)` returning `{ production, port, appUrl, db: { host, port, user, password, database }, uploadDir }`; `class ConfigError extends Error`; `APP_ROOT` (string).

- [x] **Step 1: Create the project**

```powershell
New-Item -ItemType Directory -Force server/routes, scripts, migrations, tests/helpers, client/src, client/public
```

`package.json`:

```json
{
  "name": "internal-training-hub",
  "private": true,
  "type": "module",
  "engines": { "node": "22.x" },
  "scripts": {
    "start": "node server/index.js",
    "dev:api": "node --env-file=.env --watch server/index.js",
    "dev:web": "vite",
    "build": "vite build",
    "migrate": "node --env-file=.env scripts/migrate.js",
    "worker": "node --env-file=.env scripts/worker.js",
    "test": "vitest run"
  }
}
```

Build tools go in `dependencies` so a production-only install can still build:

```powershell
npm install express@5 helmet@8 mysql2@3 react@19 react-dom@19 vite@8 "@vitejs/plugin-react@6" tailwindcss@4 "@tailwindcss/vite@4" "@fontsource-variable/plus-jakarta-sans@5"
npm install -D vitest@5 supertest@7
```

`.gitignore`:

```text
node_modules/
client/dist/
.env
*.log
```

`.env.example` (every variable from spec section 13; later milestones use the rest):

```text
NODE_ENV=
APP_URL=
PORT=
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=
DB_USER=
DB_PASSWORD=
SESSION_SECRET=
BOOTSTRAP_ADMIN_EMAIL=
ALLOWED_EMAIL_DOMAINS=
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASSWORD=
MAIL_FROM=
# Absolute path, not public, outside the build folder
UPLOAD_DIR=
MUX_TOKEN_ID=
MUX_TOKEN_SECRET=
MUX_WEBHOOK_SECRET=
MUX_SIGNING_KEY_ID=
MUX_SIGNING_PRIVATE_KEY=
MUX_TEST_ASSETS=
AI_ENABLED=false
OPENAI_API_KEY=
OPENAI_MODEL=gpt-6-luna
OPENAI_MODEL_AUTHORING=
AI_DAILY_USER_LIMIT=50
AI_MONTHLY_BUDGET_USD=
# Tests only: a server account that may create and drop databases
TEST_DB_URL=
```

`vitest.config.js`:

```js
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/**/*.test.js'] },
});
```

- [x] **Step 2: Write the failing test** `tests/config.test.js`

```js
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../server/config.js';

const appRoot = path.resolve(os.tmpdir(), 'ith-app');
const good = {
  APP_URL: 'http://localhost:3000',
  DB_HOST: '127.0.0.1',
  DB_NAME: 'training',
  DB_USER: 'root',
  UPLOAD_DIR: path.resolve(os.tmpdir(), 'ith-uploads'),
};
const load = (over = {}) => loadConfig({ ...good, ...over }, appRoot);

describe('configuration (spec section 13)', () => {
  test('returns typed settings with defaults', () => {
    expect(load()).toEqual({
      production: false,
      port: 3000,
      appUrl: 'http://localhost:3000',
      db: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'training' },
      uploadDir: good.UPLOAD_DIR,
    });
  });

  test('names every missing value', () => {
    expect(() => loadConfig({}, appRoot)).toThrow(ConfigError);
    expect(() => loadConfig({}, appRoot)).toThrow(/APP_URL, DB_HOST, DB_NAME, DB_USER, UPLOAD_DIR/);
  });

  test('production needs a database password and https', () => {
    expect(() => load({ NODE_ENV: 'production' })).toThrow(/DB_PASSWORD/);
    expect(() => load({ NODE_ENV: 'production', DB_PASSWORD: 'x' })).toThrow(/https/);
  });

  test.each([
    ['a relative path', 'uploads', /absolute/],
    ['inside the app folder', path.join(appRoot, 'uploads'), /outside/],
    ['the app folder itself', appRoot, /outside/],
    ['inside a Hostinger build folder', path.resolve('/home/u1/domains/x/hbuilds/uploads'), /hbuilds/],
    ['inside the public folder', path.resolve('/home/u1/domains/x/public_html/files'), /public_html/],
  ])('refuses an upload folder that is %s', (_name, dir, message) => {
    expect(() => load({ UPLOAD_DIR: dir })).toThrow(message);
  });
});
```

- [x] **Step 3: Run it and see it fail**

Run: `npx vitest run tests/config.test.js`
Expected: FAIL, cannot find `../server/config.js`.

- [x] **Step 4: Write** `server/config.js`

```js
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export class ConfigError extends Error {}

const isInside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

export function loadConfig(env = process.env, appRoot = APP_ROOT) {
  const value = (name) => String(env[name] ?? '').trim();
  const production = value('NODE_ENV') === 'production';

  const required = ['APP_URL', 'DB_HOST', 'DB_NAME', 'DB_USER', 'UPLOAD_DIR'];
  if (production) required.push('DB_PASSWORD');
  const missing = required.filter((name) => !value(name));
  if (missing.length) {
    throw new ConfigError(`Missing required environment variable(s): ${missing.join(', ')}. See .env.example.`);
  }

  const appUrl = value('APP_URL').replace(/\/+$/, '');
  if (!URL.canParse(appUrl)) throw new ConfigError('APP_URL must be a full address, for example https://training.example.com');
  if (production && !appUrl.startsWith('https://')) throw new ConfigError('APP_URL must start with https:// in production.');

  const uploadDir = value('UPLOAD_DIR');
  if (!path.isAbsolute(uploadDir)) throw new ConfigError('UPLOAD_DIR must be an absolute path.');
  if (isInside(appRoot, uploadDir)) throw new ConfigError('UPLOAD_DIR must be outside the app folder, or a redeploy deletes the files.');
  const replaced = path.resolve(uploadDir).split(path.sep).find((part) => part === 'hbuilds' || part === 'public_html');
  if (replaced) throw new ConfigError(`UPLOAD_DIR must not be inside ${replaced}: Hostinger overwrites it on every deploy.`);

  return {
    production,
    port: Number(value('PORT') || 3000),
    appUrl,
    db: {
      host: value('DB_HOST'),
      port: Number(value('DB_PORT') || 3306),
      user: value('DB_USER'),
      password: String(env.DB_PASSWORD ?? ''),
      database: value('DB_NAME'),
    },
    uploadDir: path.resolve(uploadDir),
  };
}
```

- [x] **Step 5: Run the test**

Run: `npx vitest run tests/config.test.js`
Expected: PASS.

- [x] **Step 6: Commit**

```powershell
git add package.json package-lock.json .gitignore .env.example vitest.config.js server/config.js tests/config.test.js
git commit -m "M1: project setup and validated configuration"
```

---

### Task 2: Database and migrations

**Files:**
- Create: `server/db.js`, `server/migrate.js`, `scripts/migrate.js`, `migrations/001_jobs.sql`, `tests/helpers/db.js`
- Test: `tests/migrate.test.js`

**Interfaces:**
- Consumes: `loadConfig().db`.
- Produces: `createDb(dbConfig, poolOptions?)` returning `{ pool, query(sql, params) , close() }` (`query` resolves to rows, or to `{ affectedRows, insertId }` for writes); `migrate(db, dir?)` resolving to the list of file names applied; `createScratchDb()` resolving to `{ db, dbConfig, drop() }`.

- [x] **Step 1: Write** `tests/helpers/db.js`

```js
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
```

- [x] **Step 2: Write the failing test** `tests/migrate.test.js`

```js
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => { scratch = await createScratchDb(); });
afterAll(async () => { await scratch?.drop(); });

describe('migrations (spec sections 10 and 13)', () => {
  test('apply once and are safe to run again', async () => {
    expect(await migrate(scratch.db)).toEqual(['001_jobs.sql']);
    expect(await migrate(scratch.db)).toEqual([]);
  });

  test('create InnoDB utf8mb4 tables', async () => {
    const rows = await scratch.db.query(
      `SELECT TABLE_NAME AS table_name, ENGINE AS engine_name, TABLE_COLLATION AS collation_name
       FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY TABLE_NAME`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(['jobs', 'schema_migrations', 'worker_runs']);
    for (const row of rows) {
      expect(row.engine_name).toBe('InnoDB');
      expect(row.collation_name).toMatch(/^utf8mb4/);
    }
  });

  test('run new files in number order', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ith-mig-'));
    await writeFile(path.join(dir, '010_second.sql'), 'ALTER TABLE t ADD COLUMN b INT;');
    await writeFile(path.join(dir, '009_first.sql'), '-- a comment; with a semicolon\nCREATE TABLE t (a INT) ENGINE=InnoDB;\n');
    await writeFile(path.join(dir, 'notes.txt'), 'ignored');
    expect(await migrate(scratch.db, dir)).toEqual(['009_first.sql', '010_second.sql']);
  });

  test('stop at a broken file and do not record it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ith-mig-'));
    await writeFile(path.join(dir, '020_broken.sql'), 'CREATE TABLE oops (');
    await expect(migrate(scratch.db, dir)).rejects.toThrow(/020_broken\.sql/);
    const rows = await scratch.db.query('SELECT name FROM schema_migrations WHERE name = ?', ['020_broken.sql']);
    expect(rows).toEqual([]);
  });
});
```

- [x] **Step 3: Run it and see it fail**

Run: `npx vitest run tests/migrate.test.js`
Expected: FAIL, cannot find `../server/db.js`.

- [x] **Step 4: Write** `server/db.js`

```js
import mysql from 'mysql2/promise';

export function createDb(dbConfig, poolOptions = {}) {
  const pool = mysql.createPool({
    ...dbConfig,
    connectionLimit: 5, // shared hosting: keep pools small
    charset: 'utf8mb4',
    timezone: 'Z',
    ...poolOptions,
  });
  // So that column defaults and NOW() are UTC too.
  pool.pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));

  return {
    pool,
    async query(sql, params = []) {
      const [result] = await pool.execute(sql, params);
      return result;
    },
    close: () => pool.end(),
  };
}
```

- [x] **Step 5: Write** `server/migrate.js`

```js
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
```

- [x] **Step 6: Write** `migrations/001_jobs.sql`

```sql
CREATE TABLE IF NOT EXISTS jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  type VARCHAR(50) NOT NULL,
  payload MEDIUMTEXT NULL,
  status ENUM('queued', 'running', 'done', 'failed') NOT NULL DEFAULT 'queued',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  run_after DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  locked_at DATETIME(3) NULL,
  locked_by VARCHAR(64) NULL,
  last_error VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY jobs_ready (status, run_after, id),
  KEY jobs_locked_by (locked_by)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS worker_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  started_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  jobs_done INT UNSIGNED NOT NULL DEFAULT 0,
  jobs_failed INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY worker_runs_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

- [x] **Step 7: Write** `scripts/migrate.js`

```js
import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { migrate } from '../server/migrate.js';

const db = createDb(loadConfig().db, { connectionLimit: 1 });
try {
  const applied = await migrate(db);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Nothing to apply.');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
```

- [x] **Step 8: Run the test**

Run: `npx vitest run tests/migrate.test.js`
Expected: PASS.

- [x] **Step 9: Commit**

```powershell
git add server/db.js server/migrate.js scripts/migrate.js migrations tests
git commit -m "M1: database pool and numbered migrations"
```

---

### Task 3: Upload folder

**Files:**
- Create: `server/storage.js`
- Test: `tests/storage.test.js`

**Interfaces:**
- Produces: `checkUploadDir(dir)` resolving to `{ createdAt: string }`, the time the marker file was first written. A value that stays the same after a redeploy proves the folder survived.

- [x] **Step 1: Write the failing test** `tests/storage.test.js`

```js
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkUploadDir } from '../server/storage.js';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'ith-up-'));

describe('upload folder (spec section 3)', () => {
  test('creates the folder and remembers when', async () => {
    const dir = path.join(await temp(), 'nested', 'uploads');
    const first = await checkUploadDir(dir);
    expect(Number.isNaN(Date.parse(first.createdAt))).toBe(false);
    expect(await checkUploadDir(dir)).toEqual(first);
  });

  test('fails clearly when the path is a file', async () => {
    const file = path.join(await temp(), 'file');
    await writeFile(file, 'x');
    await expect(checkUploadDir(file)).rejects.toThrow(/UPLOAD_DIR/);
  });
});
```

- [x] **Step 2: Run it and see it fail**

Run: `npx vitest run tests/storage.test.js`
Expected: FAIL, cannot find `../server/storage.js`.

- [x] **Step 3: Write** `server/storage.js`

```js
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MARKER = '.storage-marker';

export async function checkUploadDir(dir) {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const marker = path.join(dir, MARKER);
    try {
      await writeFile(marker, new Date().toISOString(), { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    return { createdAt: (await readFile(marker, 'utf8')).trim() };
  } catch (err) {
    throw new Error(`UPLOAD_DIR is not a writable folder: ${err.message}`);
  }
}
```

- [x] **Step 4: Run the test**

Run: `npx vitest run tests/storage.test.js`
Expected: PASS.

- [x] **Step 5: Commit**

```powershell
git add server/storage.js tests/storage.test.js
git commit -m "M1: upload folder check outside the build folder"
```

---

### Task 4: Web app and health check

**Files:**
- Create: `server/app.js`, `server/routes/health.js`, `server/index.js`
- Test: `tests/app.test.js`

**Interfaces:**
- Consumes: `createDb`, `migrate`, `checkUploadDir`, `loadConfig`, `APP_ROOT`.
- Produces: `createApp({ db, config, storage, clientDir })` returning an Express app. `GET /api/health` answers `{ status, database, uploads: { since }, worker: { lastFinishedAt } }`, with 503 when the database fails.

- [x] **Step 1: Write the failing test** `tests/app.test.js`

```js
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from '../server/app.js';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch, clientDir, app;
const config = { production: false };
const storage = { createdAt: '2026-12-01T00:00:00.000Z' };

beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
  clientDir = await mkdtemp(path.join(os.tmpdir(), 'ith-client-'));
  await writeFile(path.join(clientDir, 'index.html'), '<title>Internal Training Hub</title>');
  app = createApp({ db: scratch.db, config, storage, clientDir });
});
afterAll(async () => { await scratch?.drop(); });

describe('health check (spec section 11)', () => {
  test('reports app, database, uploads and worker', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok', database: 'ok', uploads: { since: storage.createdAt }, worker: { lastFinishedAt: null },
    });
  });

  test('shows the last finished worker run', async () => {
    await scratch.db.query(
      "INSERT INTO worker_runs (started_at, finished_at) VALUES ('2026-12-01 10:00:00', '2026-12-01 10:00:05')",
    );
    const res = await request(app).get('/api/health');
    expect(res.body.worker.lastFinishedAt).toBe('2026-12-01T10:00:05.000Z');
  });

  test('answers 503 without leaking the database error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { query: async () => { throw new Error('Access denied for user secret@host'); } };
    const res = await request(createApp({ db: broken, config, storage, clientDir })).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', database: 'error' });
    expect(res.text).not.toContain('secret');
  });
});

describe('web app', () => {
  test('serves the React app on any page address', async () => {
    for (const url of ['/', '/courses', '/lessons/5']) {
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      expect(res.text).toContain('Internal Training Hub');
    }
  });

  test('answers unknown API addresses with JSON 404', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });

  test('sets security headers (spec section 12)', async () => {
    const { headers } = await request(app).get('/');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-powered-by']).toBeUndefined();
  });
});
```

- [x] **Step 2: Run it and see it fail**

Run: `npx vitest run tests/app.test.js`
Expected: FAIL, cannot find `../server/app.js`.

- [x] **Step 3: Write** `server/routes/health.js`

```js
import { Router } from 'express';

export function healthRouter({ db, storage }) {
  const router = Router();
  router.get('/', async (_req, res) => {
    let database = 'ok';
    let lastFinishedAt = null;
    try {
      const [row] = await db.query('SELECT MAX(finished_at) AS at FROM worker_runs');
      lastFinishedAt = row.at ? row.at.toISOString() : null;
    } catch (err) {
      database = 'error';
      console.error('[health] database check failed:', err.message);
    }
    res.status(database === 'ok' ? 200 : 503).json({
      status: database === 'ok' ? 'ok' : 'degraded',
      database,
      uploads: { since: storage.createdAt },
      worker: { lastFinishedAt },
    });
  });
  return router;
}
```

- [x] **Step 4: Write** `server/app.js`

```js
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { healthRouter } from './routes/health.js';

export function createApp({ db, config, storage, clientDir }) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
  }));

  app.use('/api/health', healthRouter({ db, storage }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (existsSync(path.join(clientDir, 'index.html'))) {
    app.use(express.static(clientDir, { index: false }));
    app.get('/{*page}', (_req, res) => res.sendFile('index.html', { root: clientDir }));
  }

  app.use((err, _req, res, next) => {
    console.error('[app] request failed:', err.message);
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({ error: 'Something went wrong. Try again shortly.' });
  });
  return app;
}
```

- [x] **Step 5: Write** `server/index.js`

```js
import path from 'node:path';
import { createApp } from './app.js';
import { APP_ROOT, loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { checkUploadDir } from './storage.js';

try {
  const config = loadConfig();
  const db = createDb(config.db);
  const applied = await migrate(db);
  if (applied.length) console.log(`[start] applied ${applied.join(', ')}`);
  const storage = await checkUploadDir(config.uploadDir);
  const clientDir = path.join(APP_ROOT, 'client', 'dist');
  createApp({ db, config, storage, clientDir }).listen(config.port, (err) => {
    if (err) throw err;
    console.log(`[start] listening on port ${config.port}`);
  });
} catch (err) {
  console.error(`[start] could not start: ${err.message}`);
  process.exit(1);
}
```

- [x] **Step 6: Run the tests**

Run: `npm test`
Expected: PASS, all files.

- [x] **Step 7: Commit**

```powershell
git add server tests/app.test.js
git commit -m "M1: Express app, security headers and health check"
```

---

### Task 5: Job queue

**Files:**
- Create: `server/jobs.js`
- Test: `tests/jobs.test.js`

**Interfaces:**
- Consumes: `db.query`, tables from `001_jobs.sql`.
- Produces:
  - `enqueue(db, type, payload = {}, { delaySeconds = 0 } = {})` resolving to the job id
  - `claim(db, workerId)` resolving to `{ id, type, payload, attempts }` or `null`
  - `complete(db, jobId, workerId)`
  - `fail(db, job, workerId, error)`
  - `recoverStale(db)`
  - `MAX_RETRIES = 5`, `STALE_AFTER_SECONDS`

- [x] **Step 1: Write the failing test** `tests/jobs.test.js`

```js
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { claim, complete, enqueue, fail, MAX_RETRIES, recoverStale } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch, db;
beforeAll(async () => { scratch = await createScratchDb(); db = scratch.db; await migrate(db); });
beforeEach(async () => { await db.query('DELETE FROM jobs'); });
afterAll(async () => { await scratch?.drop(); });

const row = async (id) => (await db.query('SELECT * FROM jobs WHERE id = ?', [id]))[0];
const makeDue = (id) => db.query('UPDATE jobs SET run_after = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [id]);

describe('job queue (spec section 11)', () => {
  test('hands out a queued job with its payload', async () => {
    const id = await enqueue(db, 'send_email', { to: 'a@example.com' });
    expect(await claim(db, 'w1')).toEqual({ id, type: 'send_email', payload: { to: 'a@example.com' }, attempts: 1 });
    expect(await claim(db, 'w2')).toBeNull();
  });

  test('never gives one job to two workers', async () => {
    for (let i = 0; i < 10; i += 1) await enqueue(db, 'cleanup');
    const claimed = await Promise.all(Array.from({ length: 10 }, (_, i) => claim(db, `w${i}`)));
    const ids = claimed.filter(Boolean).map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });

  test('leaves a delayed job alone', async () => {
    await enqueue(db, 'cleanup', {}, { delaySeconds: 60 });
    expect(await claim(db, 'w1')).toBeNull();
  });

  test('clears the payload when done, because links in it are secrets', async () => {
    const id = await enqueue(db, 'send_email', { link: 'secret' });
    await claim(db, 'w1');
    await complete(db, id, 'w1');
    expect(await row(id)).toMatchObject({ status: 'done', payload: null, locked_by: null });
  });

  test('retries five times, waiting longer each time, then fails', async () => {
    const id = await enqueue(db, 'cleanup');
    const waits = [];
    for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt += 1) {
      const job = await claim(db, 'w1');
      expect(job.attempts).toBe(attempt);
      await fail(db, job, 'w1', new Error(`boom ${attempt}`));
      const after = await row(id);
      if (after.status === 'queued') {
        waits.push(after.run_after - after.updated_at);
        await makeDue(id);
      }
    }
    expect(waits).toHaveLength(MAX_RETRIES);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(await row(id)).toMatchObject({ status: 'failed', last_error: 'boom 6' });
  });

  test('takes back a job whose worker died, but not a fresh one', async () => {
    const old = await enqueue(db, 'cleanup');
    await claim(db, 'dead');
    await db.query('UPDATE jobs SET locked_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ?', [old]);
    const fresh = await enqueue(db, 'cleanup');
    await claim(db, 'alive');
    await recoverStale(db);
    expect(await row(old)).toMatchObject({ status: 'queued', locked_by: null });
    expect(await row(fresh)).toMatchObject({ status: 'running', locked_by: 'alive' });
  });
});
```

- [x] **Step 2: Run it and see it fail**

Run: `npx vitest run tests/jobs.test.js`
Expected: FAIL, cannot find `../server/jobs.js`.

- [x] **Step 3: Write** `server/jobs.js`

```js
export const MAX_RETRIES = 5;
const RETRY_DELAYS_SECONDS = [60, 300, 900, 3600, 14400];
// Longer than Hostinger's 30 minute cron limit, so a running job is never taken back.
export const STALE_AFTER_SECONDS = 31 * 60;
const DEADLOCK = 1213;

export async function enqueue(db, type, payload = {}, { delaySeconds = 0 } = {}) {
  const result = await db.query(
    'INSERT INTO jobs (type, payload, run_after) VALUES (?, ?, UTC_TIMESTAMP(3) + INTERVAL ? SECOND)',
    [type, JSON.stringify(payload), delaySeconds],
  );
  return result.insertId;
}

/** workerId must be unique to one worker, which holds one job at a time. */
export async function claim(db, workerId) {
  for (let tries = 1; ; tries += 1) {
    try {
      const result = await db.query(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = UTC_TIMESTAMP(3), locked_by = ?
         WHERE status = 'queued' AND run_after <= UTC_TIMESTAMP(3)
         ORDER BY run_after, id LIMIT 1`,
        [workerId],
      );
      if (!result.affectedRows) return null;
      break;
    } catch (err) {
      if (err.errno !== DEADLOCK || tries >= 5) throw err;
    }
  }
  const [job] = await db.query(
    "SELECT id, type, payload, attempts FROM jobs WHERE status = 'running' AND locked_by = ?",
    [workerId],
  );
  return { ...job, payload: JSON.parse(job.payload ?? '{}') };
}

export async function complete(db, jobId, workerId) {
  await db.query(
    `UPDATE jobs SET status = 'done', payload = NULL, last_error = NULL, locked_at = NULL, locked_by = NULL
     WHERE id = ? AND locked_by = ?`,
    [jobId, workerId],
  );
}

export async function fail(db, job, workerId, error) {
  const message = String(error?.message ?? error).slice(0, 1000);
  const retry = job.attempts <= MAX_RETRIES;
  const delay = retry ? RETRY_DELAYS_SECONDS[job.attempts - 1] : 0;
  await db.query(
    `UPDATE jobs SET status = ?, run_after = UTC_TIMESTAMP(3) + INTERVAL ? SECOND,
       last_error = ?, locked_at = NULL, locked_by = NULL
     WHERE id = ? AND locked_by = ?`,
    [retry ? 'queued' : 'failed', delay, message, job.id, workerId],
  );
}

export async function recoverStale(db) {
  await db.query(
    `UPDATE jobs SET status = IF(attempts > ?, 'failed', 'queued'),
       last_error = 'The worker stopped before finishing this job.', locked_at = NULL, locked_by = NULL
     WHERE status = 'running' AND locked_at < UTC_TIMESTAMP(3) - INTERVAL ? SECOND`,
    [MAX_RETRIES, STALE_AFTER_SECONDS],
  );
}
```

- [x] **Step 4: Run the test**

Run: `npx vitest run tests/jobs.test.js`
Expected: PASS.

- [x] **Step 5: Commit**

```powershell
git add server/jobs.js tests/jobs.test.js
git commit -m "M1: MySQL job queue with retries and stale lock recovery"
```

---

### Task 6: Cron worker

**Files:**
- Create: `server/worker.js`, `scripts/worker.js`
- Test: `tests/worker.test.js`

**Interfaces:**
- Consumes: everything exported by `server/jobs.js`.
- Produces: `runWorker({ db, handlers, budgetMs = 240000, now = Date.now })` resolving to `{ done, failed }`. A handler is `async (payload, { db }) => void`; throwing means retry. Later milestones add handlers in `scripts/worker.js`. Handler error messages must not contain secrets.

- [x] **Step 1: Write the failing test** `tests/worker.test.js`

```js
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { enqueue } from '../server/jobs.js';
import { migrate } from '../server/migrate.js';
import { runWorker } from '../server/worker.js';
import { createScratchDb } from './helpers/db.js';

let scratch, db;
beforeAll(async () => { scratch = await createScratchDb(); db = scratch.db; await migrate(db); });
beforeEach(async () => {
  await db.query('DELETE FROM jobs');
  await db.query('DELETE FROM worker_runs');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(async () => { await scratch?.drop(); });

const statuses = async () => (await db.query('SELECT status FROM jobs ORDER BY id')).map((r) => r.status);

describe('worker (spec section 11)', () => {
  test('runs waiting jobs, records the run and exits', async () => {
    await enqueue(db, 'hello', { n: 1 });
    await enqueue(db, 'hello', { n: 2 });
    const seen = [];
    expect(await runWorker({ db, handlers: { hello: async (p) => seen.push(p.n) } })).toEqual({ done: 2, failed: 0 });
    expect(seen).toEqual([1, 2]);
    const [run] = await db.query('SELECT * FROM worker_runs');
    expect(run).toMatchObject({ jobs_done: 2, jobs_failed: 0 });
    expect(run.finished_at).not.toBeNull();
  });

  test('records a run even with nothing to do', async () => {
    await runWorker({ db, handlers: {} });
    expect(await db.query('SELECT id FROM worker_runs')).toHaveLength(1);
  });

  test('keeps going after a failure, and refuses unknown job types', async () => {
    await enqueue(db, 'breaks');
    await enqueue(db, 'toString');
    await enqueue(db, 'works');
    const handlers = { breaks: async () => { throw new Error('no'); }, works: async () => {} };
    expect(await runWorker({ db, handlers })).toEqual({ done: 1, failed: 2 });
    expect(await statuses()).toEqual(['queued', 'queued', 'done']);
  });

  test('starts no new job after four minutes', async () => {
    await enqueue(db, 'slow');
    await enqueue(db, 'slow');
    let clock = 0;
    const handlers = { slow: async () => { clock += 5 * 60_000; } };
    expect(await runWorker({ db, handlers, now: () => clock })).toEqual({ done: 1, failed: 0 });
    expect(await statuses()).toEqual(['done', 'queued']);
  });

  test('forgets runs older than 30 days', async () => {
    await db.query('INSERT INTO worker_runs (started_at) VALUES (UTC_TIMESTAMP(3) - INTERVAL 31 DAY)');
    await runWorker({ db, handlers: {} });
    expect(await db.query('SELECT id FROM worker_runs')).toHaveLength(1);
  });
});
```

- [x] **Step 2: Run it and see it fail**

Run: `npx vitest run tests/worker.test.js`
Expected: FAIL, cannot find `../server/worker.js`.

- [x] **Step 3: Write** `server/worker.js`

```js
import { randomUUID } from 'node:crypto';
import { claim, complete, fail, recoverStale } from './jobs.js';

export async function runWorker({ db, handlers, budgetMs = 4 * 60_000, now = Date.now }) {
  const workerId = randomUUID();
  const deadline = now() + budgetMs;
  await db.query('DELETE FROM worker_runs WHERE started_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY');
  const run = await db.query('INSERT INTO worker_runs (started_at) VALUES (UTC_TIMESTAMP(3))');
  await recoverStale(db);

  let done = 0;
  let failed = 0;
  while (now() < deadline) {
    const job = await claim(db, workerId);
    if (!job) break;
    try {
      if (!Object.hasOwn(handlers, job.type)) throw new Error(`No handler for job type "${job.type}"`);
      await handlers[job.type](job.payload, { db });
      await complete(db, job.id, workerId);
      done += 1;
    } catch (err) {
      await fail(db, job, workerId, err);
      failed += 1;
      console.error(`[worker] job ${job.id} (${job.type}) failed: ${err.message}`);
    }
  }

  await db.query(
    'UPDATE worker_runs SET finished_at = UTC_TIMESTAMP(3), jobs_done = ?, jobs_failed = ? WHERE id = ?',
    [done, failed, run.insertId],
  );
  return { done, failed };
}
```

- [x] **Step 4: Write** `scripts/worker.js`

```js
import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { runWorker } from '../server/worker.js';

// Job handlers are added here by later milestones.
const handlers = {};

let db;
try {
  db = createDb(loadConfig().db, { connectionLimit: 2 });
  const { done, failed } = await runWorker({ db, handlers });
  if (done || failed) console.log(`[worker] done ${done}, failed ${failed}`);
} catch (err) {
  console.error(`[worker] run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await db?.close();
}
```

- [x] **Step 5: Run the tests**

Run: `npm test`
Expected: PASS, all files.

- [x] **Step 6: Commit**

```powershell
git add server/worker.js scripts/worker.js tests/worker.test.js
git commit -m "M1: cron worker"
```

---

### Task 7: React shell

**Files:**
- Create: `vite.config.js`, `client/index.html`, `client/public/logo.png`, `client/src/main.jsx`, `client/src/App.jsx`, `client/src/theme.css`

**Interfaces:**
- Consumes: `GET /api/health`.
- Produces: Tailwind tokens `page`, `surface`, `surface-low`, `surface-high`, `line`, `ink`, `ink-soft`, `primary`, `primary-fill`, `success`, `success-soft`, `danger`, `danger-soft`; build output in `client/dist`.

- [x] **Step 1: Write** `vite.config.js`

```js
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  plugins: [react(), tailwindcss()],
  // Never inline assets as data: URIs. The content security policy only allows fonts from our own address.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
```

- [x] **Step 2: Write the page files**

Copy the real Zawadie logo to the web app:

```powershell
Copy-Item "Docs/Zawadie Logo.png" client/public/logo.png
```

`client/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Internal Training Hub</title>
    <link rel="icon" href="/logo.png" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
```

`client/src/main.jsx`:

```jsx
import '@fontsource-variable/plus-jakarta-sans';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './theme.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`client/src/theme.css` (colours from `docs/design/internal_training_hub/DESIGN.md`):

```css
@import "tailwindcss";

@theme {
  --color-page: #fff8f7;
  --color-surface: #ffffff;
  --color-surface-low: #fff0f1;
  --color-surface-high: #ffe1e3;
  --color-line: #e4bdc1;
  --color-ink: #281719;
  --color-ink-soft: #5c3f43;
  --color-primary: #bb0045;
  --color-primary-fill: #e51a5a;
  --color-success: #006c3f;
  --color-success-soft: #8cf8b6;
  --color-danger: #93000a;
  --color-danger-soft: #ffdad6;
  --font-sans: "Plus Jakarta Sans Variable", system-ui, sans-serif;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 20px;
}

body {
  @apply bg-page text-ink font-sans text-sm antialiased;
}

:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
```

`client/src/App.jsx`:

```jsx
import { useCallback, useEffect, useState } from 'react';

export default function App() {
  const [health, setHealth] = useState({ loading: true });

  const load = useCallback(() => {
    setHealth({ loading: true });
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setHealth({ data }))
      .catch(() => setHealth({ failed: true }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const ok = health.data?.status === 'ok';

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="flex items-center gap-3 bg-surface p-4 lg:block">
        <img src="/logo.png" alt="Zawadie Solutions" className="h-8 w-auto" />
        <p className="font-bold lg:mt-3">Internal Training Hub</p>
      </aside>
      <main className="mx-auto w-full max-w-[1080px] p-4 lg:p-8">
        <h1 className="text-[28px] font-bold">Setting up</h1>
        <section className="mt-6 rounded-md border border-line bg-surface p-6" aria-live="polite">
          {health.loading && <p>Checking the system…</p>}
          {health.failed && <p className="text-danger">The server could not be reached.</p>}
          {health.data && <p className={ok ? 'text-success' : 'text-danger'}>{ok ? 'All systems are working.' : 'The database is not available.'}</p>}
          {!health.loading && !ok && (
            <button type="button" onClick={load} className="mt-4 rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white">
              Try again
            </button>
          )}
        </section>
      </main>
    </div>
  );
}
```

- [x] **Step 3: Build and check locally**

Create a local database and `.env` from `.env.example` (`APP_URL=http://localhost:3000`, `DB_*`, an `UPLOAD_DIR` outside the project folder), then:

```powershell
npm run build
npm run dev:api
```

`npm start` does not read `.env` (on Hostinger the variables come from hPanel), so locally use `npm run dev:api`, which does. Without the `assetsInlineLimit` setting above, the first check found a content security policy error: Vite inlined a small font as a `data:` URI, which `font-src 'self'` blocks.

Expected: the build writes `client/dist`; `http://localhost:3000` shows "All systems are working."; the browser console shows no content security policy errors; at 360px width nothing scrolls sideways.

- [x] **Step 4: Run the worker once**

Run: `npm run worker`, then open `http://localhost:3000/api/health`.
Expected: `worker.lastFinishedAt` is a time from a moment ago.

- [x] **Step 5: Commit**

```powershell
git add vite.config.js client
git commit -m "M1: React shell with design tokens"
```

---

### Task 8: Documents

**Files:**
- Create: `README.md`
- Modify: `CLAUDE.md`, both plans (path references)
- Rename: `Docs/` to `docs/`, `Docs/Design/` to `docs/design/`, the requirements document to `docs/requirements.md`

- [x] **Step 1: Rename the documents so that Git records it**

Windows treats `Docs` and `docs` as the same name, but the Linux host does not. Git records a rename only for tracked files, so commit them first, then rename through a temporary name:

```powershell
git add Docs "Internal Training Hub Project Requirements.md"
git commit -m "M1: specification, design and plans"
git mv Docs docs-tmp
git mv docs-tmp docs
git mv docs/Design docs/design-tmp
git mv docs/design-tmp docs/design
git mv "Internal Training Hub Project Requirements.md" docs/requirements.md
git ls-files docs
```

Expected: every path listed starts with `docs/`, and the design screens with `docs/design/`. If a folder is locked (OneDrive or an open editor), pause syncing or close the file and run the failed command again.

Then change `Docs/`, `Docs/Design/` and the old requirements file name to the new paths in both plans.

- [x] **Step 2: Update** `CLAUDE.md` (spec section 1, item 8)

It already records the stack rules, commands, folder layout and milestone. Change its document paths to the new ones, remove the note about the rename, mark M1 as in progress, and correct any command that behaved differently from this plan.

- [x] **Step 3: Write** `README.md` (spec section 13, Operations)

````markdown
# Internal Training Hub

Private training platform for Zawadie Solutions.

## Local setup
1. Node.js 22 and a MySQL or MariaDB server.
2. `npm install`, copy `.env.example` to `.env` and fill it in.
3. `npm run build`, then `npm run dev:api` (it reads `.env`; `npm start` does not). Migrations run at start.

## Tests
Set `TEST_DB_URL` to an account that may create and drop databases, then `npm test`.

## Deployment (Hostinger)
- Node.js web app from this repository, Node 22, framework Express (or Other).
- Build command `npm run build`, entry file `server/index.js`. Every push redeploys.
- Variables are set in hPanel. `UPLOAD_DIR` must be outside `hbuilds` and `public_html`.
- Cron (UTC), the command from section 11 of the specification, with Node 22.
- Check `/api/health`.

## Key rotation, backup and restore
Written and tested in milestone M5.
````

- [x] **Step 4: Check and commit**

Run: `git status --short` and confirm no `.env` is listed.

```powershell
git add README.md CLAUDE.md docs
git commit -m "M1: documents"
```

---

### Task 9: First deployment

**Postponed (developer decision, 2 December, roadmap D8):** the app is built and run on localhost first, and this task is done when the finished app is uploaded to Hostinger. The M1 exit checks "live health check", "cron runs" and "uploads survive redeploy" are proven then.

This task is done by the developer in hPanel. Secrets are typed into hPanel, never into a chat or the repository.

- [ ] **Step 1:** On GitHub, check that `zawadie-solutions/internal-training-hub` is private, then push `main` (confirm before pushing).
- [ ] **Step 2:** In hPanel, create the MySQL database. Note the database server version here: `________`.
- [ ] **Step 3:** Add a Node.js web app from the repository: Node 22, framework Express or Other, build command `npm run build`, entry file `server/index.js`. A Vite preset would publish static files only.
- [ ] **Step 4:** Set `NODE_ENV=production`, `APP_URL`, `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `UPLOAD_DIR=/home/USER/domains/DOMAIN/training-uploads`. Leave `PORT` unset unless the logs show one is needed.
- [ ] **Step 5: Exit check, live health.** Open `https://DOMAIN/api/health`. Expected: `"status":"ok"`. Write down `uploads.since`: `________`. If the app does not start, read the log line starting `[start]`.
- [ ] **Step 6:** Add the cron job (replace USER and DOMAIN, confirm both paths in hPanel, keep it within 255 characters):

```text
/opt/alt/alt-nodejs22/root/bin/node --env-file=/home/USER/domains/DOMAIN/hbuilds/config/.env /home/USER/domains/DOMAIN/hbuilds/current/nodejs/scripts/worker.js
```

Choose every minute. If hPanel refuses, choose every 5 minutes and record it in `README.md`.

- [ ] **Step 7: Exit check, cron runs.** Wait for two intervals and reload the health address twice. Expected: `worker.lastFinishedAt` is recent and moves forward. If it stays empty, check that the `.env` path in the command exists.
- [ ] **Step 8: Exit check, uploads survive.** Push a one-line change to `README.md`, wait for the redeploy, reload the health address. Expected: `uploads.since` is **identical** to step 5. If it changed, stop: the folder does not persist, and section 3 requires another location before M3.
- [ ] **Step 9:** Record the results of steps 2, 6, 7 and 8 in `README.md`, tick the definition of done in spec section 14, commit, and ask for review.

## Spec coverage for M1

| Spec item | Task |
| --- | --- |
| Section 3: runtime, Express, React and Vite, MySQL | 1, 2, 4, 7 |
| Section 3: uploads outside the build folder | 1, 3, 9 |
| Section 3: small pools | 2, 6 |
| Section 10: numbered migrations, UTC | 2 |
| Section 11: health endpoint | 4 |
| Section 11: worker rules and cron command | 5, 6, 9 |
| Section 12: security headers (sessions, CSRF and rate limits are M2) | 4 |
| Section 13: configuration and startup failure | 1, 4 |
| Section 13: first deployment steps 3, 4, 6, 7 | 9 |
| Section 13: mailbox, Mux, OpenAI projects, restore (M2, M3, M5) | not in M1 |
| Section 14: `.env.example`, `README.md`, `CLAUDE.md` | 1, 8 |
