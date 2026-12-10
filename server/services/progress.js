import { cleanRanges, coveredSeconds, growthAllowed, mergeRanges, MIN_ELAPSED_SECONDS, owedSeconds } from './watched.js';

const FIRST_REPORT_SECONDS = 15;
/** The best attempt on a lesson's quiz must reach this score (Q6). The only place this number lives. */
export const QUIZ_PASS_PERCENT = 80;

// The user and course ids given to the functions below must be numbers (from the database or toId): they are Map keys.
const marks = (items) => items.map(() => '?').join(',');

/**
 * The published lessons and the SOPs a learner can open, per course. One query each, whatever the number of courses.
 * `hasQuiz` is true only when the published version itself has an approved quiz (Q6).
 */
export async function courseContent(db, courseIds) {
  const content = new Map(courseIds.map((id) => [id, { lessons: [], sops: [] }]));
  if (!courseIds.length) return content;
  const ids = [...content.keys()];
  const lessons = await db.query(
    `SELECT l.course_id, l.id, l.is_required, v.id AS version_id, v.title, vd.mux_asset_id, q.lesson_version_id AS quiz_version_id
     FROM lessons l
     JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published'
     LEFT JOIN videos vd ON vd.lesson_version_id = v.id
     LEFT JOIN quizzes q ON q.lesson_version_id = v.id AND q.status = 'approved'
     WHERE l.course_id IN (${marks(ids)}) ORDER BY l.course_id, l.position, l.id`, ids);
  for (const row of lessons) {
    content.get(row.course_id).lessons.push({ id: row.id, versionId: row.version_id, title: row.title, isRequired: Boolean(row.is_required), assetId: row.mux_asset_id,
      hasQuiz: row.quiz_version_id !== null });
  }
  // Every SOP belongs to a lesson version. A row that also claims a course is counted by neither.
  const sops = await db.query(
    `SELECT l.course_id, m.lesson_version_id, m.stored_name FROM materials m
     JOIN lesson_versions v ON v.id = m.lesson_version_id
     JOIN lessons l ON l.id = v.lesson_id AND l.published_version_id = v.id
     WHERE m.type = 'sop' AND m.course_id IS NULL AND l.course_id IN (${marks(ids)})`, ids);
  for (const row of sops) content.get(row.course_id).sops.push({ versionId: row.lesson_version_id, storedName: row.stored_name });
  return content;
}

/**
 * What each person has watched, read and completed, and their best quiz score per lesson version.
 * Four queries, whatever the number of people.
 */
export async function personFacts(db, userIds) {
  const facts = new Map(userIds.map((id) => [id, { watched: new Map(), read: new Map(), done: new Set(), quiz: new Map() }]));
  if (!userIds.length) return facts;
  const ids = [...facts.keys()];
  for (const row of await db.query(`SELECT user_id, mux_asset_id, percent, updated_at FROM video_progress WHERE user_id IN (${marks(ids)})`, ids)) {
    facts.get(row.user_id).watched.set(row.mux_asset_id, { percent: Number(row.percent), at: row.updated_at });
  }
  for (const row of await db.query(`SELECT user_id, stored_name, read_at FROM material_reads WHERE user_id IN (${marks(ids)})`, ids)) {
    facts.get(row.user_id).read.set(row.stored_name, row.read_at);
  }
  for (const row of await db.query(`SELECT user_id, lesson_id FROM lesson_progress WHERE user_id IN (${marks(ids)})`, ids)) {
    facts.get(row.user_id).done.add(row.lesson_id);
  }
  for (const row of await db.query(
    `SELECT user_id, lesson_version_id, MAX(score_percent) AS best, COUNT(*) AS attempts, MAX(created_at) AS at
     FROM quiz_attempts WHERE user_id IN (${marks(ids)}) GROUP BY user_id, lesson_version_id`, ids)) {
    facts.get(row.user_id).quiz.set(row.lesson_version_id, { best: Number(row.best), attempts: Number(row.attempts), at: row.at });
  }
  return facts;
}

/**
 * THE completion and course-progress rule (FR-PRG-02, FR-PRG-03). Every screen and report gets its figures from here.
 * A lesson is complete if any version of it was completed, or its published version meets the conditions now: the
 * video watched to the threshold and its own SOPs read (`unlocked`, which also opens the quiz, Q7) and, when the
 * published version has an approved quiz, a best attempt on that version of at least QUIZ_PASS_PERCENT (Q6).
 * A completion stored earlier stays, so a quiz added later never takes a lesson back.
 */
function judgeCourse({ lessons, sops }, person, threshold) {
  const states = new Map();
  let completed = 0;
  let total = 0;
  for (const lesson of lessons) {
    const own = sops.filter((s) => s.versionId === lesson.versionId);
    const sopsRead = own.filter((s) => person.read.has(s.storedName)).length;
    const hasVideo = lesson.assetId !== null;
    const videoPercent = hasVideo ? person.watched.get(lesson.assetId)?.percent ?? 0 : null;
    const unlocked = (!hasVideo || videoPercent >= threshold) && sopsRead === own.length;
    const tried = lesson.hasQuiz ? person.quiz.get(lesson.versionId) : undefined;
    const quizBest = tried?.best ?? null;
    const quizPassed = lesson.hasQuiz ? quizBest !== null && quizBest >= QUIZ_PASS_PERCENT : null;
    const meets = unlocked && quizPassed !== false;
    const recorded = person.done.has(lesson.id);
    const done = recorded || meets;
    states.set(lesson.id, {
      completed: done, recorded, meets, unlocked, versionId: lesson.versionId, title: lesson.title, isRequired: lesson.isRequired,
      videoPercent, sopsRead, sopsTotal: own.length,
      hasQuiz: lesson.hasQuiz, quizBest, quizPassed, quizAttempts: tried?.attempts ?? 0,
    });
    if (lesson.isRequired) {
      total += 1;
      if (done) completed += 1;
    }
  }
  return { lessons: states, progress: { completed, total, percent: total ? Math.floor((completed * 100) / total) : null } };
}

/** The rule applied to many (person, course) pairs. Reads only. */
export async function progressFor(db, pairs, threshold) {
  const content = await courseContent(db, [...new Set(pairs.map((p) => p.courseId))]);
  const facts = await personFacts(db, [...new Set(pairs.map((p) => p.userId))]);
  return new Map(pairs.map((p) => [`${p.userId}:${p.courseId}`, judgeCourse(content.get(p.courseId), facts.get(p.userId), threshold)]));
}

export async function courseStates(db, userId, courseId, threshold) {
  return (await progressFor(db, [{ userId, courseId }], threshold)).get(`${userId}:${courseId}`);
}

/**
 * Keeps every lesson that meets the conditions now, so that a later change to the material does not undo it (G2).
 * A lesson with neither video, SOP nor quiz counts as complete (G6) but is not kept: the person did nothing there,
 * and it is usually only empty while a lead is replacing its SOP. Returns the states it worked from, per course.
 * The learner pages call this too, because a lesson can come to meet the conditions without a report from the person
 * (published after its SOP was read). The caller must have checked that this person can open these courses.
 */
export async function recordMany(db, userId, courseIds, threshold) {
  const results = await progressFor(db, courseIds.map((courseId) => ({ userId, courseId })), threshold);
  const states = new Map(courseIds.map((courseId) => [courseId, results.get(`${userId}:${courseId}`)]));
  for (const { lessons } of states.values()) {
    for (const [lessonId, state] of lessons) {
      if (state.recorded || !state.meets || (state.videoPercent === null && state.sopsTotal === 0 && !state.hasQuiz)) continue;
      await db.query('INSERT IGNORE INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [userId, lessonId, state.versionId]);
    }
  }
  return states;
}

/** recordMany for one course. */
export async function recordCompletions(db, userId, courseId, threshold) {
  return (await recordMany(db, userId, [courseId], threshold)).get(courseId);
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
