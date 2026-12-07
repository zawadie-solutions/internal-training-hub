import { toId } from '../validate.js';

/** A lesson learners can see: its published pointer leads to its own version, and that version says published. */
const PUBLISHED_LESSONS = `lessons pl JOIN lesson_versions pv
  ON pv.id = pl.published_version_id AND pv.lesson_id = pl.id AND pv.status = 'published'`;

/**
 * The learner access rule (decision S5), in one place. A course is open when it is active, has a published lesson,
 * and the person is an admin or a member of its team. Admin assignments will widen this later in M4.
 * Parameters for OPEN_COURSE: [isAdmin (1 or 0), userId].
 */
const OPEN_COURSE = `c.status = 'active'
  AND EXISTS (SELECT 1 FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id)
  AND (? = 1 OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = c.team_id AND tm.user_id = ?))`;
const who = (user) => [user.role === 'admin' ? 1 : 0, user.id];

const COURSE_COLUMNS = `c.id, c.team_id, t.name AS team_name, c.title, c.description,
  (SELECT COUNT(*) FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id) AS lesson_count`;
const courseJson = (row) => ({ id: row.id, teamId: row.team_id, teamName: row.team_name, title: row.title, description: row.description, lessonCount: Number(row.lesson_count) });

export async function openCourses(db, user) {
  const rows = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE ${OPEN_COURSE} ORDER BY t.name, c.title, c.id`, who(user));
  return rows.map(courseJson);
}

async function openCourse(db, user, courseId) {
  const [row] = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE c.id = ? AND ${OPEN_COURSE}`, [courseId, ...who(user)]);
  return row ? courseJson(row) : null;
}

const publishedLessons = async (db, courseId) => (await db.query(
  `SELECT pl.id, pl.is_required, pv.title FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = ? ORDER BY pl.position, pl.id`, [courseId]))
  .map((row) => ({ id: row.id, title: row.title, isRequired: Boolean(row.is_required) }));

/** All a learner is told about a file. Never the lead's details (reading status and errors, owner, position). */
const learnerMaterial = (row) => ({ id: row.id, type: row.type, originalName: row.original_name, mime: row.mime, size: row.size, caption: row.caption });

// A material has exactly one owner. A row that claims both is not trusted by either list, or by the download rule.
const courseSops = async (db, courseId) => (await db.query(
  "SELECT * FROM materials WHERE course_id = ? AND lesson_version_id IS NULL AND type = 'sop' ORDER BY position, id", [courseId]))
  .map(learnerMaterial);

const versionMaterials = async (db, versionId) => (await db.query(
  'SELECT * FROM materials WHERE lesson_version_id = ? AND course_id IS NULL ORDER BY position, id', [versionId]))
  .map(learnerMaterial);

/** A course with its published lessons and course SOPs, or null if this person cannot open it. */
export async function learnCourse(db, user, rawId) {
  const id = toId(rawId);
  const course = id ? await openCourse(db, user, id) : null;
  if (!course) return null;
  return { course, lessons: await publishedLessons(db, course.id), sops: await courseSops(db, course.id) };
}

/** The published version of a lesson in a course this person can open, or null. */
export async function openLesson(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT l.id AS lesson_id, l.course_id, v.id AS version_id, v.title, v.summary
     FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id
     JOIN courses c ON c.id = l.course_id
     WHERE l.id = ? AND v.status = 'published' AND ${OPEN_COURSE}`, [id, ...who(user)]);
  return row ?? null;
}

/** What the lesson page shows, all from the published version, or null. */
export async function learnLesson(db, user, rawId) {
  const row = await openLesson(db, user, rawId);
  const course = row ? await openCourse(db, user, row.course_id) : null;
  if (!course) return null;
  const [video] = await db.query('SELECT status, mux_playback_id FROM videos WHERE lesson_version_id = ?', [row.version_id]);
  const own = await versionMaterials(db, row.version_id);
  return {
    course,
    lessons: await publishedLessons(db, course.id),
    lesson: { id: row.lesson_id, title: row.title, summary: row.summary, video: video ? { ready: video.status === 'ready' && Boolean(video.mux_playback_id) } : null },
    sops: [...await courseSops(db, course.id), ...own.filter((m) => m.type === 'sop')],
    screenshots: own.filter((m) => m.type === 'screenshot'),
  };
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
 * The material row if this person may download it: a course SOP of an open course, or a file of a published version.
 * open_course_id is the course it was opened through.
 */
export async function openMaterial(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT m.*, c.id AS open_course_id FROM materials m
     LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
     LEFT JOIN lessons l ON l.id = v.lesson_id
     JOIN courses c ON c.id = COALESCE(m.course_id, l.course_id)
     WHERE m.id = ?
       AND ((m.lesson_version_id IS NULL AND m.type = 'sop')
         OR (m.course_id IS NULL AND v.status = 'published' AND l.published_version_id = v.id))
       AND ${OPEN_COURSE}`,
    [id, ...who(user)]);
  return row ?? null;
}
