import { cleanRanges, coveredSeconds, growthAllowed, mergeRanges, MIN_ELAPSED_SECONDS, owedSeconds } from './watched.js';

const FIRST_REPORT_SECONDS = 15;

/**
 * THE completion and course-progress rule (FR-PRG-02, FR-PRG-03). Every screen gets its figures from here.
 * A lesson is complete if any version of it was completed, or its published version meets the conditions now.
 * The SOPs counted are the ones a learner can open: course SOPs and the published version's own (one owner each).
 */
export async function courseStates(db, userId, courseId, threshold) {
  const lessons = await db.query(
    `SELECT l.id, l.is_required, v.id AS version_id, vd.mux_asset_id, p.percent,
            EXISTS (SELECT 1 FROM lesson_progress lp WHERE lp.user_id = ? AND lp.lesson_id = l.id) AS recorded
     FROM lessons l
     JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published'
     LEFT JOIN videos vd ON vd.lesson_version_id = v.id
     LEFT JOIN video_progress p ON p.user_id = ? AND p.mux_asset_id = vd.mux_asset_id
     WHERE l.course_id = ?`, [userId, userId, courseId]);
  const sops = await db.query(
    `SELECT m.lesson_version_id, r.stored_name IS NOT NULL AS is_read
     FROM materials m
     LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
     LEFT JOIN lessons l ON l.id = v.lesson_id
     LEFT JOIN material_reads r ON r.user_id = ? AND r.stored_name = m.stored_name
     WHERE m.type = 'sop' AND ((m.course_id = ? AND m.lesson_version_id IS NULL)
       OR (m.course_id IS NULL AND l.course_id = ? AND l.published_version_id = v.id))`,
    [userId, courseId, courseId]);

  const states = new Map();
  let completed = 0;
  let total = 0;
  for (const row of lessons) {
    const own = sops.filter((s) => s.lesson_version_id === null || s.lesson_version_id === row.version_id);
    const sopsRead = own.filter((s) => Number(s.is_read) === 1).length;
    const hasVideo = row.mux_asset_id !== null;
    const videoPercent = hasVideo ? Number(row.percent ?? 0) : null;
    const meets = (!hasVideo || videoPercent >= threshold) && sopsRead === own.length;
    const recorded = Number(row.recorded) === 1;
    const done = recorded || meets;
    states.set(row.id, { completed: done, recorded, meets, versionId: row.version_id, videoPercent, sopsRead, sopsTotal: own.length });
    if (row.is_required) {
      total += 1;
      if (done) completed += 1;
    }
  }
  return { lessons: states, progress: { completed, total, percent: total ? Math.floor((completed * 100) / total) : null } };
}

/**
 * Keeps every lesson that meets the conditions now, so that a later change to the material does not undo it (G2).
 * A lesson with neither video nor SOP counts as complete (G6) but is not kept: the person did nothing there, and it
 * is usually only empty while a lead is replacing its SOP. Returns the states it worked from.
 * The learner pages call this too, because a lesson can come to meet the conditions without a report from the person
 * (published after its SOP was read). The caller must have checked that this person can open the course.
 */
export async function recordCompletions(db, userId, courseId, threshold) {
  const states = await courseStates(db, userId, courseId, threshold);
  for (const [lessonId, state] of states.lessons) {
    if (state.recorded || !state.meets || (state.videoPercent === null && state.sopsTotal === 0)) continue;
    await db.query('INSERT IGNORE INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [userId, lessonId, state.versionId]);
  }
  return states;
}

/** Whole milliseconds, so that exactly 90% of the video never comes out as 89. */
const percentOf = (seconds, duration) => Math.min(100, Math.floor((Math.round(seconds * 1000) * 100) / Math.round(duration * 1000)));

/**
 * Adds a report of played seconds. Returns { error: 'no_video' | 'bad' | 'too_fast' } or { percent }.
 * The row is locked so that two tabs reporting at once cannot both claim the same time allowance.
 * reported_at is the time the watched seconds are paid up to: slightly ahead of now while the margin is in use.
 */
export async function saveWatched(db, userId, versionId, { ranges, position }) {
  const [video] = await db.query('SELECT mux_asset_id, duration_seconds FROM videos WHERE lesson_version_id = ?', [versionId]);
  const duration = Number(video?.duration_seconds ?? 0);
  if (!video?.mux_asset_id || !(duration > 0)) return { error: 'no_video' };
  const added = cleanRanges(ranges, duration);
  if (!added || !Number.isFinite(position) || position < 0) return { error: 'bad' };

  return db.transaction(async (tx) => {
    // Not INSERT IGNORE: on an existing row that takes a shared lock, and two reports then deadlock on FOR UPDATE.
    await tx.query(
      `INSERT INTO video_progress (user_id, mux_asset_id, watched_ranges) VALUES (?, ?, '[]')
       ON DUPLICATE KEY UPDATE user_id = user_id`, [userId, video.mux_asset_id]);
    const [row] = await tx.query(
      `SELECT watched_ranges, TIMESTAMPDIFF(MICROSECOND, reported_at, UTC_TIMESTAMP(3)) / 1000000 AS elapsed
       FROM video_progress WHERE user_id = ? AND mux_asset_id = ? FOR UPDATE`, [userId, video.mux_asset_id]);
    const before = JSON.parse(row.watched_ranges);
    const merged = mergeRanges([...before, ...added]);
    const growth = coveredSeconds(merged) - coveredSeconds(before);
    const elapsed = row.elapsed === null ? FIRST_REPORT_SECONDS : Math.max(MIN_ELAPSED_SECONDS, Number(row.elapsed));
    if (growth > 0 && !growthAllowed(growth, elapsed)) {
      // A refused first report still starts the clock. Without this, every retry would count as 15 seconds again.
      if (row.elapsed === null) {
        await tx.query('UPDATE video_progress SET reported_at = UTC_TIMESTAMP(3) - INTERVAL ? SECOND WHERE user_id = ? AND mux_asset_id = ?',
          [FIRST_REPORT_SECONDS, userId, video.mux_asset_id]);
      }
      return { error: 'too_fast' };
    }
    const percent = percentOf(coveredSeconds(merged), duration);
    await tx.query(
      `UPDATE video_progress SET watched_ranges = ?, last_position = ?, percent = ?,
         reported_at = UTC_TIMESTAMP(3) + INTERVAL ? MICROSECOND
       WHERE user_id = ? AND mux_asset_id = ?`,
      [JSON.stringify(merged), Math.min(position, duration), percent, Math.round(owedSeconds(growth, elapsed) * 1e6), userId, video.mux_asset_id]);
    return { percent };
  });
}

export const markRead = (db, userId, storedName) =>
  db.query('INSERT IGNORE INTO material_reads (user_id, stored_name) VALUES (?, ?)', [userId, storedName]);
