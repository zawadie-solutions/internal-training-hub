import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from '../server/app.js';
import { migrate } from '../server/migrate.js';
import { testConfig } from './helpers/config.js';
import { createScratchDb } from './helpers/db.js';

let scratch, clientDir, app;
const config = testConfig();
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
  test('answers a malformed JSON body with 400, not a crash', async () => {
    const res = await request(app).post('/api/anything').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'The request could not be read.' });
  });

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
