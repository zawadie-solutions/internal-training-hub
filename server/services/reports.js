import { isOverdue, today, trainingPairs } from './learning.js';
import { courseContent, personFacts, recordMany } from './progress.js';

export const STATUSES = ['overdue', 'due_soon', 'in_progress', 'not_started', 'completed', 'optional'];
const marks = (items) => items.map(() => '?').join(',');
const plusDays = (on, days) => new Date(Date.parse(on) + days * 86400000).toISOString().slice(0, 10);

/** One word for where a person stands on a course. "Started" means they did something, not that a lesson is empty. */
export function statusOf({ progress, lessons }, dueDate, on = today()) {
  if (!progress.total) return 'optional';
  if (progress.completed === progress.total) return 'completed';
  if (isOverdue(dueDate, progress, on)) return 'overdue';
  if (dueDate !== null && dueDate <= plusDays(on, 7)) return 'due_soon';
  const started = [...lessons.values()].some((s) => s.recorded || s.videoPercent > 0 || s.sopsRead > 0);
  return started ? 'in_progress' : 'not_started';
}

async function courseInfo(db, courseIds) {
  if (!courseIds.length) return new Map();
  const rows = await db.query(
    `SELECT c.id, c.title, c.team_id, t.name AS team_name FROM courses c JOIN teams t ON t.id = c.team_id
     WHERE c.id IN (${marks(courseIds)})`, courseIds);
  return new Map(rows.map((r) => [r.id, { id: r.id, title: r.title, teamId: r.team_id, teamName: r.team_name }]));
}

const byUrgency = (a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status)
  || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.title.localeCompare(b.title);

/**
 * The unfinished lesson this person watched or read last. A course SOP belongs to every lesson of its course, so
 * reading one counts for the first unfinished lesson.
 */
function resumeFrom(courses, content, states, facts) {
  let best = null;
  for (const course of courses) {
    const { lessons, sops } = content.get(course.id);
    const done = states.get(course.id).lessons;
    // A lesson published since the states were worked out has none, and is passed over this time.
    const unfinished = (l) => done.get(l.id)?.completed === false;
    const first = lessons.find(unfinished);
    lessons.forEach((lesson, index) => {
      if (!unfinished(lesson)) return;
      const times = [facts.watched.get(lesson.assetId)?.at,
        ...sops.filter((s) => s.versionId === lesson.versionId || (s.versionId === null && lesson === first)).map((s) => facts.read.get(s.storedName))];
      for (const at of times) {
        if (at && (!best || at > best.lastActivity)) {
          best = {
            lessonId: lesson.id, lessonTitle: lesson.title, number: index + 1, lessonCount: lessons.length,
            courseId: course.id, courseTitle: course.title, teamName: course.teamName, lastActivity: at,
          };
        }
      }
    });
  }
  return best;
}

/** A person's own dashboard (N2). Like the learner pages, it keeps completions they have earned. */
export async function myTraining(db, user, threshold) {
  const pairs = await trainingPairs(db, { userIds: [user.id], includeLed: true });
  const ids = pairs.map((p) => p.courseId);
  const states = await recordMany(db, user.id, ids, threshold);
  const info = await courseInfo(db, ids);
  const on = today();
  const courses = pairs.map(({ courseId, dueDate }) => ({
    ...info.get(courseId), progress: states.get(courseId).progress, dueDate, status: statusOf(states.get(courseId), dueDate, on),
  })).sort(byUrgency);
  const content = await courseContent(db, ids);
  const facts = (await personFacts(db, [user.id])).get(user.id);
  return {
    counts: {
      courses: courses.length,
      completed: courses.filter((c) => c.status === 'completed').length,
      dueSoon: courses.filter((c) => c.status === 'due_soon').length,
    },
    courses,
    resume: resumeFrom(courses, content, states, facts),
  };
}
