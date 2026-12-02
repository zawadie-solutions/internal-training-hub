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
