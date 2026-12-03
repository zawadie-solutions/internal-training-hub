import { readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { STORED_NAME } from '../storage.js';

const DAY_MS = 86_400_000;

async function oldFiles(dir, olderThanDays, pattern) {
  let entries;
  try { entries = await readdir(dir); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const cutoff = Date.now() - olderThanDays * DAY_MS;
  const found = [];
  for (const name of entries) {
    if (pattern && !pattern.test(name)) continue;
    const full = path.join(dir, name);
    const info = await stat(full);
    if (info.isFile() && info.mtimeMs < cutoff) found.push({ name, full });
  }
  return found;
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

    // A file counts as unused only when no material row names it. One day's grace covers an upload that is mid-way.
    let files = 0;
    for (const file of await oldFiles(path.join(uploadDir, 'materials'), 1, STORED_NAME)) {
      const used = await db.query('SELECT 1 FROM materials WHERE stored_name = ? LIMIT 1', [file.name]);
      if (!used.length) { await unlink(file.full); files += 1; }
    }
    counts.files = files;
    let temp = 0;
    for (const file of await oldFiles(path.join(uploadDir, 'tmp'), 1)) { await unlink(file.full); temp += 1; }
    counts.temp = temp;

    console.log(`[cleanup] ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  };
}
