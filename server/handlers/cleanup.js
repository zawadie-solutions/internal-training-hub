import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { abandonAnswer } from '../services/checkpoints.js';
import { STORED_NAME } from '../storage.js';

const DAY_MS = 86_400_000;
const BATCH = 200;

/** Old regular files in dir. Problems are counted, never thrown, so one bad entry cannot stop the sweep. */
async function oldFiles(dir, olderThanDays, pattern) {
  const found = [];
  let entries;
  try { entries = await readdir(dir); } catch (err) { return { found, problems: err.code === 'ENOENT' ? 0 : 1 }; }
  const cutoff = Date.now() - olderThanDays * DAY_MS;
  let problems = 0;
  for (const name of entries) {
    if (pattern && !pattern.test(name)) continue;
    const full = path.join(dir, name);
    try {
      // lstat, not stat: a symlink or folder is skipped, never followed or removed. Only plain files are candidates.
      const info = await lstat(full);
      if (info.isFile() && info.mtimeMs < cutoff) found.push({ name, full });
    } catch (err) { if (err.code !== 'ENOENT') problems += 1; }
  }
  return { found, problems };
}

async function removeAll(files, counts, key) {
  counts[key] = 0;
  for (const file of files) {
    try { await unlink(file.full); counts[key] += 1; } catch (err) { if (err.code !== 'ENOENT') counts.failed += 1; }
  }
}

/** Housekeeping for the database and the upload folder. Only looks inside materials/ and tmp/. */
export function cleanupHandler({ uploadDir }) {
  return async (_payload, { db }) => {
    const counts = {};
    const sweep = async (label, sql) => { counts[label] = (await db.query(sql)).affectedRows; };

    await sweep('sessions', 'DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP(3)');
    await sweep('tokens', 'DELETE FROM auth_tokens WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY AND (used_at IS NOT NULL OR expires_at < UTC_TIMESTAMP(3))');
    await sweep('limits', 'DELETE FROM rate_limits WHERE window_start < UTC_TIMESTAMP(3) - INTERVAL 1 DAY');
    await sweep('jobsDone', "DELETE FROM jobs WHERE status = 'done' AND created_at < UTC_TIMESTAMP(3) - INTERVAL 7 DAY");
    await sweep('jobsFailed', "DELETE FROM jobs WHERE status = 'failed' AND created_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY");
    await sweep('events', 'DELETE FROM webhook_events WHERE received_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY');

    // Retention (spec section 15): coach chat, handled escalations, daily request counts and finished checkpoint
    // answers are kept 12 months. A learner message is never younger than its coach answer, and deleting it would delete
    // the answer anyway (question_id cascades); an escalation keeps its own copy of the question and answer (message_id becomes NULL). Open escalations and pending
    // answers stay.
    // Coach answers first, so the count is not hidden by the cascade (affectedRows leaves cascaded rows out).
    counts.coachMessages = 0;
    for (const role of ['coach', 'learner']) {
      counts.coachMessages += (await db.query(
        'DELETE FROM coach_messages WHERE role = ? AND created_at < UTC_TIMESTAMP(3) - INTERVAL 12 MONTH', [role])).affectedRows;
    }
    await sweep('escalations', `DELETE FROM escalations WHERE (status = 'closed' AND closed_at < UTC_TIMESTAMP(3) - INTERVAL 12 MONTH)
      OR (status = 'answered' AND replied_at < UTC_TIMESTAMP(3) - INTERVAL 12 MONTH)`);
    await sweep('coachRequests', 'DELETE FROM coach_requests WHERE day < DATE(UTC_TIMESTAMP(3) - INTERVAL 12 MONTH)');
    await sweep('answers', "DELETE FROM checkpoint_answers WHERE status <> 'pending' AND created_at < UTC_TIMESTAMP(3) - INTERVAL 12 MONTH");

    // Retention (spec section 15, decided 11 December 2026): a person's quiz attempts on every lesson of a course go 3
    // months after they fully completed it. Fully completed means every required lesson whose published version exists
    // (what judgeCourse counts) has a stored completion; the moment is the latest of those completions. A course that is
    // not complete now (a required lesson added since, or never finished) keeps its attempts. Completions stay, so the
    // course stays complete; reports then show its quizzes as "Completed earlier". One statement, whatever the numbers.
    await sweep('quizAttempts', `DELETE qa FROM quiz_attempts qa
      JOIN lesson_versions av ON av.id = qa.lesson_version_id
      JOIN lessons al ON al.id = av.lesson_id
      JOIN (
        SELECT p.user_id, l.course_id, COUNT(DISTINCT l.id) AS done, MAX(p.completed_at) AS finished
        FROM lesson_progress p
        JOIN lessons l ON l.id = p.lesson_id AND l.is_required = 1
        JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published'
        GROUP BY p.user_id, l.course_id
      ) c ON c.user_id = qa.user_id AND c.course_id = al.course_id
      JOIN (
        SELECT l.course_id, COUNT(*) AS required
        FROM lessons l
        JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published'
        WHERE l.is_required = 1
        GROUP BY l.course_id
      ) r ON r.course_id = c.course_id
      WHERE c.done = r.required AND c.finished < UTC_TIMESTAMP(3) - INTERVAL 3 MONTH`);

    // A checkpoint answer left pending for over a day with no assess_checkpoint job waiting or running for it (the
    // worker gave up, or the job was lost) fails, frees its checkpoint and gives its coach request back.
    const stuck = await db.query(
      `SELECT a.id FROM checkpoint_answers a WHERE a.status = 'pending' AND a.created_at < UTC_TIMESTAMP(3) - INTERVAL 1 DAY
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'assess_checkpoint' AND j.status IN ('queued', 'running')
         AND JSON_EXTRACT(j.payload, '$.answerId') = a.id)`);
    for (const { id } of stuck) await abandonAnswer(db, id);
    counts.stuckAnswers = stuck.length;
    counts.failed = 0;

    // A file counts as unused only when no material row names it. One day's grace covers an upload that is mid-way.
    const materials = await oldFiles(path.join(uploadDir, 'materials'), 1, STORED_NAME);
    counts.failed += materials.problems;
    const unused = [];
    for (let i = 0; i < materials.found.length; i += BATCH) {
      const batch = materials.found.slice(i, i + BATCH);
      const rows = await db.query(
        `SELECT stored_name FROM materials WHERE stored_name IN (${batch.map(() => '?').join(', ')})`,
        batch.map((f) => f.name));
      const used = new Set(rows.map((r) => r.stored_name));
      unused.push(...batch.filter((f) => !used.has(f.name)));
    }
    await removeAll(unused, counts, 'files');

    const tmp = await oldFiles(path.join(uploadDir, 'tmp'), 1);
    counts.failed += tmp.problems;
    await removeAll(tmp.found, counts, 'temp');

    console.log(`[cleanup] ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  };
}
