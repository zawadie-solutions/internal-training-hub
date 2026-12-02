import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { createMailer } from '../server/services/mail.js';
import { runWorker } from '../server/worker.js';

let db;
try {
  const config = loadConfig();
  db = createDb(config.db, { connectionLimit: 2 });
  // Job handlers are added here by later milestones.
  const handlers = {
    send_email: sendEmailHandler({ mailer: createMailer(config), config }),
  };
  const { done, failed } = await runWorker({ db, handlers });
  if (done || failed) console.log(`[worker] done ${done}, failed ${failed}`);
} catch (err) {
  console.error(`[worker] run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await db?.close();
}
