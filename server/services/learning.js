import { toId } from '../validate.js';
import { LEADS } from './handover.js';
import { QUIZ_PASS_PERCENT, recordCompletions, recordMany } from './progress.js';
import { approvedQuestions, scoreAttempt } from './quizzes.js';

/** A lesson learners can see: its published pointer leads to its own version, and that version says published. */
const PUBLISHED_LESSONS = `lessons pl JOIN lesson_versions pv
  ON pv.id = pl.published_version_id AND pv.lesson_id = pl.id AND pv.status = 'published'`;

/**
 * The learner access rule, in one place. A course is open when it is active, has a published lesson, and the person
 * is an admin or a member of its team (decision S5), or holds it: by a direct assignment or through a bundle that
 * has it now (FR-ASN-01, FR-ASN-02). A removed holding (revoked_at) gives nothing. Holding a course opens its
 * published content only; managing it is decided in permissions.js.
 * Parameters for OPEN_COURSE: who(user).
 */
const OPEN_COURSE = `c.status = 'active'
  AND EXISTS (SELECT 1 FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id)
  AND (? = 1
    OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = c.team_id AND tm.user_id = ?)
    OR EXISTS (SELECT 1 FROM assignments a WHERE a.course_id = c.id AND a.user_id = ? AND a.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM user_bundles ub JOIN bundle_courses bc ON bc.bundle_id = ub.bundle_id
               WHERE bc.course_id = c.id AND ub.user_id = ? AND ub.revoked_at IS NULL))`;
const who = (user) => [user.role === 'admin' ? 1 : 0, user.id, user.id, user.id];

/** Course id to the earliest due date this person has for it, from any route (spec section 10). */
async function dueDates(db, userId) {
  const rows = await db.query(
    `SELECT course_id, DATE_FORMAT(MIN(due_date), '%Y-%m-%d') AS due FROM (
       SELECT course_id, due_date FROM assignments WHERE user_id = ? AND revoked_at IS NULL
       UNION ALL
       SELECT bc.course_id, ub.due_date FROM user_bundles ub JOIN bundle_courses bc ON bc.bundle_id = ub.bundle_id
       WHERE ub.user_id = ? AND ub.revoked_at IS NULL
     ) held GROUP BY course_id`, [userId, userId]);
  return new Map(rows.map((row) => [row.course_id, row.due]));
}

export const today = () => new Date().toISOString().slice(0, 10);

/** Overdue from the day after the due date (UTC) while a required lesson is not complete (L6). */
export const isOverdue = (dueDate, progress, on = today()) => dueDate !== null && dueDate < on && progress.completed < progress.total;

/**
 * Who is expected to take what (N4): a member of a course's team, or anyone holding the course, with the earliest due
 * date they hold. Only active courses with a published lesson, and nobody deactivated. Every pair is a course that
 * person can open (OPEN_COURSE), so keep the two in step.
 * A team's lead is not expected to take its courses unless assigned; `includeLed` adds them for the lead's own list.
 * userIds limits the people. scopeTeamIds is a lead's view (N1): courses of those teams, and members of those teams.
 */
export async function trainingPairs(db, { userIds = null, scopeTeamIds = null, includeLed = false } = {}) {
  if (userIds?.length === 0 || scopeTeamIds?.length === 0) return [];
  const marks = (items) => items.map(() => '?').join(',');
  const conditions = ["u.status <> 'deactivated'", "c.status = 'active'", `EXISTS (SELECT 1 FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id)`];
  const params = [];
  if (userIds) { conditions.push(`p.user_id IN (${marks(userIds)})`); params.push(...userIds); }
  if (scopeTeamIds) {
    conditions.push(`(c.team_id IN (${marks(scopeTeamIds)})
      OR EXISTS (SELECT 1 FROM team_members s WHERE s.user_id = p.user_id AND s.team_id IN (${marks(scopeTeamIds)})))`);
    params.push(...scopeTeamIds, ...scopeTeamIds);
  }
  const rows = await db.query(
    `SELECT p.user_id, p.course_id, DATE_FORMAT(MIN(p.due_date), '%Y-%m-%d') AS due FROM (
       SELECT tm.user_id, tc.id AS course_id, NULL AS due_date FROM team_members tm
         JOIN courses tc ON tc.team_id = tm.team_id JOIN users u ON u.id = tm.user_id
         ${includeLed ? '' : `WHERE NOT (${LEADS})`}
       UNION ALL
       SELECT user_id, course_id, due_date FROM assignments WHERE revoked_at IS NULL
       UNION ALL
       SELECT ub.user_id, bc.course_id, ub.due_date FROM user_bundles ub
         JOIN bundle_courses bc ON bc.bundle_id = ub.bundle_id WHERE ub.revoked_at IS NULL
     ) p JOIN users u ON u.id = p.user_id JOIN courses c ON c.id = p.course_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY p.user_id, p.course_id`, params);
  return rows.map((row) => ({ userId: row.user_id, courseId: row.course_id, dueDate: row.due }));
}

/** A course as a learner is sent it. */
const withDue = (course, progress, due) => {
  const dueDate = due.get(course.id) ?? null;
  return { ...course, progress, dueDate, overdue: isOverdue(dueDate, progress) };
};

const COURSE_COLUMNS = `c.id, c.team_id, t.name AS team_name, c.title, c.description,
  (SELECT COUNT(*) FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id) AS lesson_count`;
const courseJson = (row) => ({ id: row.id, teamId: row.team_id, teamName: row.team_name, title: row.title, description: row.description, lessonCount: Number(row.lesson_count) });

/** The open courses, each with this person's progress and due date. */
export async function openCourses(db, user, threshold) {
  const rows = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE ${OPEN_COURSE} ORDER BY t.name, c.title, c.id`, who(user));
  const due = await dueDates(db, user.id);
  // All courses together: the connection pool is small.
  const states = await recordMany(db, user.id, rows.map((row) => row.id), threshold);
  return rows.map((row) => withDue(courseJson(row), states.get(row.id).progress, due));
}

/** The ids of the teams that have a course this person can open, for the Teams screen's locked state (FR-TEAM-01). */
export async function openTeamIds(db, user) {
  const rows = await db.query(`SELECT DISTINCT c.team_id FROM courses c WHERE ${OPEN_COURSE}`, who(user));
  return new Set(rows.map((row) => row.team_id));
}

async function openCourse(db, user, courseId) {
  const [row] = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE c.id = ? AND ${OPEN_COURSE}`, [courseId, ...who(user)]);
  return row ? courseJson(row) : null;
}

/**
 * A course's published lessons in order. durationSeconds is the whole seconds of the published version's video once it
 * is ready to play (the "Course lessons" list, plan 2026-12-11 D5), otherwise null.
 */
const publishedLessons = async (db, courseId) => (await db.query(
  `SELECT pl.id, pl.kind, pl.is_required, pv.title,
     CASE WHEN vd.status = 'ready' AND vd.mux_playback_id IS NOT NULL THEN vd.duration_seconds END AS duration_seconds
   FROM ${PUBLISHED_LESSONS} LEFT JOIN videos vd ON vd.lesson_version_id = pv.id
   WHERE pl.course_id = ? ORDER BY pl.position, pl.id`, [courseId]))
  .map((row) => ({
    id: row.id, kind: row.kind, title: row.title, isRequired: Boolean(row.is_required),
    durationSeconds: row.duration_seconds === null || row.duration_seconds === undefined ? null : Math.round(Number(row.duration_seconds)),
  }));

/**
 * All a learner is told about a file, and for an SOP whether they have read it. Never the lead's details
 * (reading status and errors, owner, position).
 */
const learnerMaterial = (row, readSet) => ({
  id: row.id, type: row.type, originalName: row.original_name, mime: row.mime, size: row.size, caption: row.caption,
  ...(row.type === 'sop' && { read: readSet.has(row.stored_name) }),
});

/** The stored files this person has marked as read. */
const readFiles = async (db, userId) => new Set(
  (await db.query('SELECT stored_name FROM material_reads WHERE user_id = ?', [userId])).map((row) => row.stored_name));

// A material has exactly one owner. A row that also claims a course is not trusted by the list or the download rule.
const versionMaterials = async (db, versionId, readSet) => (await db.query(
  'SELECT * FROM materials WHERE lesson_version_id = ? AND course_id IS NULL ORDER BY position, id', [versionId]))
  .map((row) => learnerMaterial(row, readSet));

const statusOf = (s) => {
  if (s?.completed) return 'completed';
  return s?.videoPercent > 0 || s?.sopsRead > 0 || s?.quizAttempts > 0 ? 'in_progress' : 'not_started';
};
// A lesson published between the two queries has no state yet, and shows as not started.
const withStatus = (lessons, states) => lessons.map((l) => ({ ...l, status: statusOf(states.get(l.id)) }));

/** A course with its published lessons, or null if this person cannot open it. */
export async function learnCourse(db, user, rawId, threshold) {
  const id = toId(rawId);
  const course = id ? await openCourse(db, user, id) : null;
  if (!course) return null;
  const { lessons: states, progress } = await recordCompletions(db, user.id, course.id, threshold);
  return {
    course: withDue(course, progress, await dueDates(db, user.id)),
    lessons: withStatus(await publishedLessons(db, course.id), states),
  };
}

/** The published version of a lesson in a course this person can open, or null. */
export async function openLesson(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT l.id AS lesson_id, l.course_id, l.kind, v.id AS version_id, v.title, v.summary
     FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id
     JOIN courses c ON c.id = l.course_id
     WHERE l.id = ? AND v.status = 'published' AND ${OPEN_COURSE}`, [id, ...who(user)]);
  return row ?? null;
}

/** Where to start playing: where this person stopped, or the beginning if that was in the last 5 seconds. */
async function resumeAt(db, userId, video) {
  const [row] = await db.query('SELECT last_position FROM video_progress WHERE user_id = ? AND mux_asset_id = ?', [userId, video.mux_asset_id]);
  const position = Number(row?.last_position ?? 0);
  return position < Number(video.duration_seconds ?? 0) - 5 ? position : 0;
}

/** What the lesson page shows, all from the published version, or null. */
export async function learnLesson(db, user, rawId, threshold) {
  const row = await openLesson(db, user, rawId);
  const course = row ? await openCourse(db, user, row.course_id) : null;
  if (!course) return null;
  const { lessons: states, progress } = await recordCompletions(db, user.id, course.id, threshold);
  const state = states.get(row.lesson_id);
  const [video] = await db.query('SELECT status, mux_asset_id, mux_playback_id, duration_seconds FROM videos WHERE lesson_version_id = ?', [row.version_id]);
  const readSet = await readFiles(db, user.id);
  const own = await versionMaterials(db, row.version_id, readSet);
  return {
    course: withDue(course, progress, await dueDates(db, user.id)),
    lessons: withStatus(await publishedLessons(db, course.id), states),
    lesson: {
      id: row.lesson_id,
      kind: row.kind,
      title: row.title,
      summary: row.summary,
      completed: Boolean(state?.completed),
      hasQuiz: Boolean(state?.hasQuiz),
      video: video ? {
        ready: video.status === 'ready' && Boolean(video.mux_playback_id),
        percent: state?.videoPercent ?? 0,
        resumeAt: await resumeAt(db, user.id, video),
        threshold,
      } : null,
    },
    sops: own.filter((m) => m.type === 'sop'),
    screenshots: own.filter((m) => m.type === 'screenshot'),
  };
}

/** Why the quiz is still closed, in words (Q7), or null when it is open. */
function quizLock(state, threshold) {
  if (state.unlocked) return null;
  const watch = state.videoPercent !== null && state.videoPercent < threshold;
  const read = state.sopsRead < state.sopsTotal;
  const sop = state.sopsTotal > 1 ? 'the SOPs' : 'the SOP';
  if (watch && read) return `Watch at least ${threshold}% of the video and read ${sop} to open the quiz.`;
  if (watch) return `Watch at least ${threshold}% of the video to open the quiz.`;
  return `Read ${sop} to open the quiz.`;
}

const quizStanding = (state) => ({
  passPercent: QUIZ_PASS_PERCENT, bestScore: state.quizBest, attempts: state.quizAttempts,
  passed: state.quizPassed === true, completed: state.completed,
});

/**
 * The approved quiz of a lesson's published version (Q6 to Q8), without answers or explanations, or null when this
 * person cannot open the lesson or that version has no approved quiz. Like the lesson page, keeps earned completions.
 */
export async function learnQuiz(db, user, rawId, threshold) {
  const row = await openLesson(db, user, rawId);
  const questions = row ? await approvedQuestions(db, row.version_id) : null;
  if (!questions) return null;
  const state = (await recordCompletions(db, user.id, row.course_id, threshold)).lessons.get(row.lesson_id);
  // Missing only if the lesson was unpublished or replaced while this request ran.
  if (!state || state.versionId !== row.version_id) return null;
  const lockedReason = quizLock(state, threshold);
  return {
    lessonId: row.lesson_id,
    locked: lockedReason !== null,
    lockedReason,
    ...quizStanding(state),
    questions: questions.map((q) => ({ id: q.id, question: q.question, options: q.options })),
  };
}

export const QUIZ_CHANGED = 'This quiz has changed. Reload it and answer the new questions.';

/**
 * Marks and stores an attempt at the published version's approved quiz (Q7, Q8). Retries are free; the best counts.
 * Returns null (not found), { error: 'locked' | 'changed' | 'bad', message } or the result with the completions it
 * earned. 'changed': the answers are for an older quiz, or a new version was published while this one was marked (the
 * attempt is then kept on the version answered, where it counts).
 */
export async function takeQuiz(db, user, rawId, answers, threshold) {
  const row = await openLesson(db, user, rawId);
  const questions = row ? await approvedQuestions(db, row.version_id) : null;
  if (!questions) return null;
  const before = (await recordCompletions(db, user.id, row.course_id, threshold)).lessons.get(row.lesson_id);
  if (!before || before.versionId !== row.version_id) return null;
  const lockedReason = quizLock(before, threshold);
  if (lockedReason) return { error: 'locked', message: lockedReason };
  const marked = scoreAttempt(questions, answers);
  if (marked.error === 'changed') return { error: 'changed', message: QUIZ_CHANGED };
  if (marked.error) return { error: 'bad', message: marked.error };
  const passed = marked.scorePercent >= QUIZ_PASS_PERCENT;
  await db.query('INSERT INTO quiz_attempts (user_id, lesson_version_id, score_percent, passed, answers) VALUES (?, ?, ?, ?, ?)',
    [user.id, row.version_id, marked.scorePercent, passed ? 1 : 0, JSON.stringify(marked.choices)]);
  const { lessons, progress } = await recordCompletions(db, user.id, row.course_id, threshold);
  const after = lessons.get(row.lesson_id);
  // Another version was published meanwhile: its standing would not describe this attempt.
  if (after?.versionId !== row.version_id) return { error: 'changed', message: QUIZ_CHANGED };
  // `passed` here is this attempt; bestScore and completed are where the person stands now.
  return { ...quizStanding(after), scorePercent: marked.scorePercent, passed, courseProgress: progress, results: marked.results };
}

/** The transcript of the published version's video (empty without one), or null if this person cannot open the lesson. */
export async function learnTranscript(db, user, rawId) {
  const row = await openLesson(db, user, rawId);
  if (!row) return null;
  const segments = await db.query(
    `SELECT s.start_ms, s.text FROM transcript_segments s JOIN videos v ON v.id = s.video_id
     WHERE v.lesson_version_id = ? ORDER BY s.position, s.id`, [row.version_id]);
  return { segments: segments.map((s) => ({ startMs: s.start_ms, text: s.text })) };
}

/**
 * The material row if this person may download it: a file of the published version of a lesson in an open course.
 * open_course_id is the course it was opened through.
 */
export async function openMaterial(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT m.*, l.course_id AS open_course_id FROM materials m
     JOIN lesson_versions v ON v.id = m.lesson_version_id
     JOIN lessons l ON l.id = v.lesson_id AND l.published_version_id = v.id
     JOIN courses c ON c.id = l.course_id
     WHERE m.id = ? AND m.course_id IS NULL AND v.status = 'published' AND ${OPEN_COURSE}`,
    [id, ...who(user)]);
  return row ?? null;
}
