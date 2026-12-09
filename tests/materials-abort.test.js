import { createReadStream } from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { signedIn, TEST_PASSWORD } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

const streams = [];
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createReadStream: (...args) => { const s = actual.createReadStream(...args); streams.push(s); return s; } };
});

let t, leadA, lead, server, versionA;
beforeAll(async () => {
  t = await createTestApp();
  const w = await seedWorld(t.db);
  ({ versionId: versionA } = await createLesson(t.db, await createCourse(t.db, w.teamA.id), 'Verify the file', 'sop'));
  lead = w.leadA;
  leadA = await signedIn(t.app, w.leadA.email);
  await new Promise((r) => { server = t.app.listen(0, r); });
});
afterAll(async () => { server?.close(); await t?.drop(); });

describe('I4: an aborted download releases the file', () => {
  test('the read stream is destroyed when the client goes away mid-download', async () => {
    const up = await leadA.agent.post(`/api/materials/for-version/${versionA}`).set('X-CSRF-Token', leadA.csrf)
      .field('type', 'sop').attach('file', Buffer.alloc(15 * 1024 * 1024, 'a'), { filename: 'big.txt', contentType: 'text/plain' });
    expect(up.status).toBe(201);
    streams.length = 0;
    const login = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify({ email: lead.email, password: TEST_PASSWORD }),
    });
    const cookieHeader = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: server.address().port, path: `/api/materials/${up.body.material.id}/download`, headers: { cookie: cookieHeader } }, (res) => {
        expect(res.statusCode).toBe(200);
        res.pause();
        setTimeout(() => { req.destroy(); resolve(); }, 200);
      });
      req.on('error', () => {});
      req.on('timeout', reject);
    });
    expect(streams.length).toBe(1);
    await vi.waitFor(() => expect(streams[0].destroyed).toBe(true), { timeout: 3000 });
  });
});
