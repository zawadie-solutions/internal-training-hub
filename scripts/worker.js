import { createAi } from '../server/ai/provider.js';
import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { assessCheckpointHandler } from '../server/handlers/assessCheckpoint.js';
import { cleanupHandler } from '../server/handlers/cleanup.js';
import { draftCheckpointsHandler } from '../server/handlers/draftCheckpoints.js';
import { draftQuestionsHandler } from '../server/handlers/draftQuestions.js';
import { extractDocumentHandler } from '../server/handlers/extractDocument.js';
import { fetchTranscriptHandler } from '../server/handlers/fetchTranscript.js';
import { reconcileVideosHandler } from '../server/handlers/reconcileVideos.js';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { ensureRecurring, recurringRules } from '../server/recurring.js';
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
    draft_questions: draftQuestionsHandler({ ai: createAi(config) }),
    draft_checkpoints: draftCheckpointsHandler({ ai: createAi(config) }),
    assess_checkpoint: assessCheckpointHandler({ ai: createAi(config), config }),
  };
  // A failure here must not stop the worker from sending the emails that are waiting.
  // One rule at a time: a failing rule must not keep the others from being queued.
  for (const rule of recurringRules({ videoAvailable: video.available })) {
    try { await ensureRecurring(db, [rule]); } catch (err) { console.error(`[worker] recurring job ${rule.type} not queued: ${err.message}`); }
  }
  const { done, failed } = await runWorker({ db, handlers });
  if (done || failed) console.log(`[worker] done ${done}, failed ${failed}`);
} catch (err) {
  console.error(`[worker] run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await db?.close();
}
