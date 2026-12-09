let files = 0;

export async function publish(db, { lessonId, versionId }) {
  await db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await db.query('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}

export const addVideo = (db, versionId, assetId) => db.query(
  "INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', 60)",
  [versionId, assetId, `pb_${assetId}`]);

/** Adds a ready SOP row; owner is the column to set ('lesson_version_id' for a real one). Returns the stored file name. No file is written. */
export async function addSop(db, owner, id) {
  files += 1;
  const stored = `${files.toString(16).padStart(32, '0')}.txt`;
  await db.query(
    `INSERT INTO materials (${owner}, type, stored_name, original_name, mime, size, caption, position, status)
     VALUES (?, 'sop', ?, 'guide.txt', 'text/plain', 7, '', ?, 'ready')`, [id, stored, files]);
  return stored;
}

export const watch = (db, userId, assetId, percent) => db.query(
  `INSERT INTO video_progress (user_id, mux_asset_id, watched_ranges, percent) VALUES (?, ?, '[]', ?)
   ON DUPLICATE KEY UPDATE percent = VALUES(percent)`, [userId, assetId, percent]);

export const markFileRead = (db, userId, stored) =>
  db.query('INSERT IGNORE INTO material_reads (user_id, stored_name) VALUES (?, ?)', [userId, stored]);

export const assign = (db, userId, courseId, dueDate = null) =>
  db.query('INSERT INTO assignments (user_id, course_id, due_date) VALUES (?, ?, ?)', [userId, courseId, dueDate]);

/** A date `n` days from today (UTC), as YYYY-MM-DD. */
export const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
