import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { cleanupHandler } from '../server/handlers/cleanup.js';
import { extractDocumentHandler } from '../server/handlers/extractDocument.js';
import { fetchTranscriptHandler } from '../server/handlers/fetchTranscript.js';
import { reconcileVideosHandler } from '../server/handlers/reconcileVideos.js';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { ensureRecurring } from '../server/recurring.js';
import { createMailer } from '../server/services/mail.js';
import { createMuxVideo } from '../server/video/mux.js';
import { runWorker } from '../server/worker.js';

let db;
try {
  const config = loadConfig();
  db = createDb(config.db, { connectionLimit: 2 });
  const video = createMuxVideo(config);
  // Job handlers are added here by later milestones.
  const handlers = {
    send_email: sendEmailHandler({ mailer: createMailer(config), config }),
    fetch_transcript: fetchTranscriptHandler({ video }),
    reconcile_videos: reconcileVideosHandler({ video }),
    extract_document: extractDocumentHandler({ uploadDir: config.uploadDir }),
    cleanup: cleanupHandler({ uploadDir: config.uploadDir }),
  };
  // A failure here must not stop the worker from sending the emails that are waiting.
  try {
    await ensureRecurring(db, [
      ...(video.available ? [{ type: 'reconcile_videos', everySeconds: 600 }] : []),
      { type: 'cleanup', everySeconds: 86400 },
    ]);
  } catch (err) { console.error(`[worker] recurring jobs not queued: ${err.message}`); }
  const { done, failed } = await runWorker({ db, handlers });
  if (done || failed) console.log(`[worker] done ${done}, failed ${failed}`);
} catch (err) {
  console.error(`[worker] run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await db?.close();
}
