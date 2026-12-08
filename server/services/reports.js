import { isOverdue, today, trainingPairs } from './learning.js';
import { manageableTeamIds } from './permissions.js';
import { courseContent, personFacts, progressFor, recordMany } from './progress.js';

export const STATUSES = ['overdue', 'due_soon', 'in_progress', 'not_started', 'completed', 'optional'];
const marks = (items) => items.map(() => '?').join(',');
const plusDays = (on, days) => new Date(Date.parse(on) + days * 86400000).toISOString().slice(0, 10);

/** "Started" means they did something, not that a lesson is empty. */
const hasStarted = (lessons) => [...lessons.values()].some((s) => s.recorded || s.videoPercent > 0 || s.sopsRead > 0);

/** One word for where a person stands on a course. */
export function statusOf({ progress, lessons }, dueDate, on = today()) {
  if (!progress.total) return 'optional';
  if (progress.completed === progress.total) return 'completed';
  if (isOverdue(dueDate, progress, on)) return 'overdue';
  if (dueDate !== null && dueDate <= plusDays(on, 7)) return 'due_soon';
  return hasStarted(lessons) ? 'in_progress' : 'not_started';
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
    started: hasStarted(states.get(courseId).lessons),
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

const summarise = (rows) => {
  const completed = rows.filter((r) => r.status === 'completed').length;
  return {
    people: new Set(rows.map((r) => r.userId)).size,
    enrolments: rows.length,
    completed,
    overdue: rows.filter((r) => r.status === 'overdue').length,
    percent: rows.length ? Math.floor((completed * 100) / rows.length) : null,
  };
};

const groupBy = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return [...groups];
};

/**
 * One row per person and course this viewer may see (N1), without courses that have nothing required (N6).
 * Every figure and name in the reports comes from these rows, so the scope is decided here only. Reads only (N7).
 * A lead's scope is the teams they lead; anyone who leads none gets no rows.
 */
async function enrolments(db, user, threshold) {
  const scopeTeamIds = user.role === 'admin' ? null : await manageableTeamIds(db, user);
  const pairs = await trainingPairs(db, { scopeTeamIds });
  const results = await progressFor(db, pairs, threshold);
  const info = await courseInfo(db, [...new Set(pairs.map((p) => p.courseId))]);
  const ids = [...new Set(pairs.map((p) => p.userId))];
  const people = new Map((ids.length ? await db.query(`SELECT id, name, email, status FROM users WHERE id IN (${marks(ids)})`, ids) : [])
    .map((u) => [u.id, u]));
  const on = today();
  return pairs.map(({ userId, courseId, dueDate }) => {
    const result = results.get(`${userId}:${courseId}`);
    const person = people.get(userId);
    const course = info.get(courseId);
    return {
      userId, name: person.name || person.email, email: person.email, invited: person.status === 'invited',
      courseId, courseTitle: course.title, teamId: course.teamId, teamName: course.teamName,
      progress: result.progress, dueDate, status: statusOf(result, dueDate, on),
    };
  }).filter((row) => row.status !== 'optional');
}

const matching = (rows, { teamId, courseId, status, q }) => {
  const text = q?.toLowerCase();
  return rows.filter((r) => (!teamId || r.teamId === teamId) && (!courseId || r.courseId === courseId) && (!status || r.status === status)
    && (!text || r.name.toLowerCase().includes(text) || r.email.toLowerCase().includes(text)));
};

const teamSummaries = (rows) => groupBy(rows, 'teamId')
  .map(([id, list]) => ({ id, name: list[0].teamName, ...summarise(list) })).sort((a, b) => a.name.localeCompare(b.name));

/** The dashboard of an admin or lead (N3). */
export async function overview(db, user, threshold) {
  const rows = await enrolments(db, user, threshold);
  const managed = new Set(await manageableTeamIds(db, user));
  return {
    totals: summarise(rows),
    teams: teamSummaries(rows.filter((r) => managed.has(r.teamId))),
    overdue: rows.filter((r) => r.status === 'overdue')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name)).slice(0, 5)
      .map(({ userId, name, courseId, courseTitle, dueDate }) => ({ userId, name, courseId, courseTitle, dueDate })),
  };
}

/** Analytics: by person, course and team. The filter choices ignore the filters but not the scope. */
export async function report(db, user, filters, threshold) {
  const all = await enrolments(db, user, threshold);
  const rows = matching(all, filters);
  const people = groupBy(rows, 'userId').map(([id, list]) => ({
    id, name: list[0].name, email: list[0].email, invited: list[0].invited, ...summarise(list),
    courses: list.map((r) => ({ id: r.courseId, title: r.courseTitle, teamName: r.teamName, progress: r.progress, dueDate: r.dueDate, status: r.status }))
      .sort(byUrgency),
  })).sort((a, b) => b.overdue - a.overdue || a.name.localeCompare(b.name));
  const courses = groupBy(rows, 'courseId')
    .map(([id, list]) => ({ id, title: list[0].courseTitle, teamName: list[0].teamName, ...summarise(list) }))
    .sort((a, b) => b.overdue - a.overdue || a.title.localeCompare(b.title));
  const options = {
    teams: groupBy(all, 'teamId').map(([id, list]) => ({ id, name: list[0].teamName })).sort((a, b) => a.name.localeCompare(b.name)),
    courses: groupBy(all, 'courseId').map(([id, list]) => ({ id, title: list[0].courseTitle, teamName: list[0].teamName }))
      .sort((a, b) => a.title.localeCompare(b.title) || a.teamName.localeCompare(b.teamName)),
  };
  return { people, courses, teams: teamSummaries(rows), options };
}

const STATUS_WORDS = { overdue: 'Overdue', due_soon: 'Due soon', in_progress: 'In progress', not_started: 'Not started', completed: 'Completed' };

// What a spreadsheet may run as a formula: = + - @ (also full width), even behind spaces or invisible characters.
const SIGN = String.raw`[\p{Z}\p{Cc}\p{Cf}]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]`;
const AT_START = new RegExp(String.raw`^(?:[\t\r\n]|${SIGN})`, 'u');
// Where the list separator is a semicolon, a spreadsheet can start a new cell in the middle of a quoted value.
const AFTER_BREAK = new RegExp(String.raw`(?<=[;\t\r\n])(?=${SIGN})`, 'gu');

/** A quoted cell, with an apostrophe wherever a formula could start. */
const cell = (value) => {
  const text = String(value ?? '');
  const safe = `${AT_START.test(text) ? "'" : ''}${text.replace(AFTER_BREAK, "'")}`;
  return `"${safe.replaceAll('"', '""')}"`;
};

export async function reportCsv(db, user, filters, threshold) {
  const rows = matching(await enrolments(db, user, threshold), filters)
    .sort((a, b) => a.name.localeCompare(b.name) || a.courseTitle.localeCompare(b.courseTitle));
  const lines = [
    ['Name', 'Email', 'Account', 'Course', 'Team', 'Required lessons completed', 'Required lessons', 'Status', 'Due date'],
    ...rows.map((r) => [r.name, r.email, r.invited ? 'Invited' : 'Active', r.courseTitle, r.teamName,
      r.progress.completed, r.progress.total, STATUS_WORDS[r.status], r.dueDate ?? '']),
  ];
  // The byte order mark lets Excel read the file as UTF-8.
  return `\uFEFF${lines.map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Progress for the team cards: the whole team for those who manage it, their own for other members (FR-TEAM-01). */
export async function teamProgress(db, user, threshold) {
  const teams = {};
  const managed = new Set(await manageableTeamIds(db, user));
  if (managed.size) {
    const rows = (await enrolments(db, user, threshold)).filter((r) => managed.has(r.teamId));
    for (const { id, enrolments: count, completed, percent } of teamSummaries(rows)) teams[id] = { kind: 'team', enrolments: count, completed, percent };
  }
  const mine = await trainingPairs(db, { userIds: [user.id], includeLed: true });
  const memberOf = new Set((await db.query('SELECT team_id FROM team_members WHERE user_id = ?', [user.id])).map((r) => r.team_id));
  const results = await progressFor(db, mine, threshold);
  const info = await courseInfo(db, mine.map((p) => p.courseId));
  for (const { userId, courseId } of mine) {
    const { teamId } = info.get(courseId);
    if (managed.has(teamId) || !memberOf.has(teamId)) continue;
    const { progress } = results.get(`${userId}:${courseId}`);
    if (!progress.total) continue;
    const entry = teams[teamId] ?? { kind: 'own', completed: 0, total: 0 };
    entry.completed += progress.completed;
    entry.total += progress.total;
    entry.percent = Math.floor((entry.completed * 100) / entry.total);
    teams[teamId] = entry;
  }
  return { teams };
}
