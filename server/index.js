import path from 'node:path';
import { createAi } from './ai/provider.js';
import { createApp } from './app.js';
import { APP_ROOT, loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { ensureBootstrapAdmin } from './services/bootstrap.js';
import { checkUploadDir } from './storage.js';
import { createMuxVideo } from './video/mux.js';

try {
  const config = loadConfig();
  const db = createDb(config.db);
  const applied = await migrate(db);
  if (applied.length) console.log(`[start] applied ${applied.join(', ')}`);
  const bootstrap = await ensureBootstrapAdmin(db, config);
  if (bootstrap !== 'skipped') console.log(`[start] first admin invitation ${bootstrap}; the worker sends the email`);
  const storage = await checkUploadDir(config.uploadDir);
  const clientDir = path.join(APP_ROOT, 'client', 'dist');
  createApp({ db, config, storage, clientDir, video: createMuxVideo(config), ai: createAi(config) }).listen(config.port, (err) => {
    if (err) throw err;
    console.log(`[start] listening on port ${config.port}`);
  });
} catch (err) {
  console.error(`[start] could not start: ${err.message}`);
  process.exit(1);
}
