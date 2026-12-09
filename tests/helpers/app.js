import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';
import { migrate } from '../../server/migrate.js';
import { testConfig } from './config.js';
import { createScratchDb } from './db.js';
import { fakeVideo } from './fakeVideo.js';

const storage = { createdAt: '2026-12-01T00:00:00.000Z' };
const clientDir = path.join(os.tmpdir(), 'ith-no-client');

/** A migrated scratch database and an app on top of it. appWith() builds a second app with other settings. */
export async function createTestApp(overrides = {}, { video = fakeVideo() } = {}) {
  const scratch = await createScratchDb();
  await migrate(scratch.db);
  const uploadDir = overrides.uploadDir ?? await mkdtemp(path.join(os.tmpdir(), 'ith-uploads-'));
  const config = testConfig({ ...overrides, uploadDir });
  const appWith = (more = {}) => createApp({ db: scratch.db, config: testConfig({ ...overrides, uploadDir, ...more }), storage, clientDir, video });
  return { app: appWith(), appWith, db: scratch.db, dbConfig: scratch.dbConfig, config, video, drop: scratch.drop };
}
