import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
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
