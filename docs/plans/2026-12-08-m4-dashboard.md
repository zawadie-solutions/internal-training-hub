# M4 Dashboard and Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everyone gets a dashboard of their own training; admins and team leads get an overview, an Analytics screen with a CSV export for admins, and progress on the team cards (FR-PRG-04). This finishes M4.

**Architecture:** The completion rule in `server/services/progress.js` becomes a pure function fed by bulk loaders, so one rule serves a single learner and a report of hundreds with a fixed number of queries. Who is expected to take what is decided in `server/services/learning.js`; `server/services/reports.js` turns that into dashboard and report shapes. No new tables.

**Tech Stack:** Express 5, mysql2 (MariaDB 10.4 locally), React 19, Vite, Tailwind 4, Vitest and Supertest. No new packages.

## Global Constraints

- Spec `docs/requirements.md` wins; Task 6 changes it for the developer's decisions of 8 December 2026 (N1, N2).
- FR-PRG-04: "Dashboards show progress to admins (everyone), leads (own courses) and learners (self), with filters and overdue status"; "CSV export for admins; permissions match section 4".
- Access is denied unless a rule allows it. Signed out 401; a role that never may 403. Every new endpoint has role and cross-team tests.
- Lesson completion and course progress are computed in one place (`server/services/progress.js`) so every screen agrees. Overdue means the due date is before today (UTC) and a required lesson is not complete.
- Keep database pools small: no query per person or per course in reports.
- Parameterised queries only. No migrations are needed; if one is, new migrations start at 009.
- Screens: loading, empty, error and no-access states; from 360px; WCAG 2.1 AA; status in words as well as colour; no inline styles (the page's security policy blocks them). Escape all user text (React does; never `dangerouslySetInnerHTML`).
- **Never open, print or copy any `.env` file.** Do not run `npm run dev:api`, `worker` or `migrate`.
- The developer's app runs on port 3300 from this folder: do not write `client/dist` (build with `npx vite build --outDir <scratch folder> --emptyOutDir`).
- Tests from PowerShell: `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"; npm test`. Do not push. Cite requirement IDs.

## Decisions

| ID | Decision | Source |
| --- | --- | --- |
| N1 | A lead sees: everyone's progress on the courses of teams they lead, and the progress of members of those teams on any course. | Developer, 8 December |
| N2 | A person's dashboard lists their team courses and assigned courses (not every course an admin could open). | Developer, 8 December |
| N3 | Admins and leads see totals, completion per team and the five most overdue on the dashboard. Analytics opens on people, overdue first. | Developer, 8 December |
| N4 | A person counts for a course in reports if it is their team's or assigned to them. A lead is not counted on their own team's courses unless assigned; those courses still show in their own list. Admins have no special case. | Developer approved |
| N5 | Invited people are included and marked "Invited"; deactivated people are left out. | Developer approved |
| N6 | A course with no required lesson shows in a person's own list as "No required lessons" and is left out of reports and totals. | This plan |
| N7 | Reports only read. Completions are still stored only when the person's own pages or reports are used. | This plan |
| N8 | The team filter and the Teams view mean the team the course belongs to. | This plan |
| N9 | Left out: video thumbnail on the resume card, activity feed, reminder emails, quiz scores. | Developer approved |

## File Structure

| File | Responsibility |
| --- | --- |
| `server/services/progress.js` (modify) | The one completion rule, bulk loaders, storing completions |
| `server/services/learning.js` (modify) | Adds `trainingPairs`, `today`, `isOverdue` |
| `server/services/reports.js` (create) | Status words, own training, resume, overview, report, team figures, CSV |
| `server/routes/progress.js` (modify) | New GET endpoints |
| `client/src/pages/Home.jsx` (rewrite), `client/src/components/dashboard/*` | Dashboard |
| `client/src/pages/Analytics.jsx`, `client/src/components/StatusPill.jsx` (create), `client/src/pages/Teams.jsx` (modify) | Analytics and team cards |
| `tests/helpers/training.js`, `tests/progress-bulk.test.js`, `tests/dashboard.test.js`, `tests/reports.test.js` (create) | Tests |

---

### Task 1: One completion rule for one person or many (FR-PRG-02, FR-PRG-03)

**Files:** Modify `server/services/progress.js`, `server/services/learning.js` (`openCourses` only). Create `tests/helpers/training.js`, `tests/progress-bulk.test.js`.

**Interfaces produced:**
- `courseContent(db, courseIds) -> Map<courseId, { lessons: [{ id, versionId, title, isRequired, assetId }], sops: [{ versionId|null, storedName }] }>` (lessons in course order; an entry for every id asked)
- `personFacts(db, userIds) -> Map<userId, { watched: Map<assetId, { percent, at }>, read: Map<storedName, Date>, done: Set<lessonId> }>` (an entry for every id asked)
- `progressFor(db, pairs: [{ userId, courseId }], threshold) -> Map<'userId:courseId', { lessons: Map<lessonId, state>, progress: { completed, total, percent } }>`
- `recordMany(db, userId, courseIds, threshold) -> Map<courseId, same value as above>`
- `courseStates` and `recordCompletions` keep their present signatures and results.

- [ ] **Step 1: Test helpers** `tests/helpers/training.js`

```js
let files = 0;

export async function publish(db, { lessonId, versionId }) {
  await db.query("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await db.query('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}

export const addVideo = (db, versionId, assetId) => db.query(
  "INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', 60)",
  [versionId, assetId, `pb_${assetId}`]);

/** owner is 'course_id' or 'lesson_version_id'. Returns the stored file name. No file is written. */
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
```

- [ ] **Step 2: Failing tests** `tests/progress-bulk.test.js`

```js
import { afterAll, beforeAll, expect, test } from 'vitest';
import { courseStates, progressFor, recordMany } from '../server/services/progress.js';
import { createUser } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, markFileRead, publish, watch } from './helpers/training.js';

let t, w, courseA, courseB, people;

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id, 'A');
  courseB = await createCourse(t.db, w.teamB.id, 'B');
  const filmed = await createLesson(t.db, courseA, 'Filmed');
  await addVideo(t.db, filmed.versionId, 'as_one');
  await publish(t.db, filmed);
  const read = await createLesson(t.db, courseA, 'Read');
  const ownSop = await addSop(t.db, 'lesson_version_id', read.versionId);
  await publish(t.db, read);
  const courseSop = await addSop(t.db, 'course_id', courseA);
  people = [];
  for (let i = 0; i < 4; i += 1) people.push(await createUser(t.db));
  await watch(t.db, people[1].id, 'as_one', 95);
  await markFileRead(t.db, people[2].id, courseSop);
  await watch(t.db, people[3].id, 'as_one', 100);
  await markFileRead(t.db, people[3].id, courseSop);
  await markFileRead(t.db, people[3].id, ownSop);
});
afterAll(async () => { await t?.drop(); });

const pairs = () => people.flatMap((p) => [courseA, courseB].map((courseId) => ({ userId: p.id, courseId })));

test('many people at once get what each would get alone (FR-PRG-03)', async () => {
  const bulk = await progressFor(t.db, pairs(), 90);
  expect(bulk.size).toBe(8);
  for (const { userId, courseId } of pairs()) {
    expect(bulk.get(`${userId}:${courseId}`)).toEqual(await courseStates(t.db, userId, courseId, 90));
  }
  expect(bulk.get(`${people[3].id}:${courseA}`).progress).toEqual({ completed: 2, total: 2, percent: 100 });
  expect(bulk.get(`${people[0].id}:${courseA}`).progress).toEqual({ completed: 0, total: 2, percent: 0 });
  expect(bulk.get(`${people[0].id}:${courseB}`).progress).toEqual({ completed: 0, total: 0, percent: null });
});

test('the number of queries does not grow with people or courses', async () => {
  let count = 0;
  const counting = { ...t.db, query: (...args) => { count += 1; return t.db.query(...args); } };
  await progressFor(counting, pairs().slice(0, 1), 90);
  const one = count;
  count = 0;
  await progressFor(counting, pairs(), 90);
  expect(count).toBe(one);
});

test('reading a report stores nothing; recording stores what is met now (N7)', async () => {
  const rows = () => t.db.query('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [people[3].id]);
  await progressFor(t.db, pairs(), 90);
  expect(await rows()).toHaveLength(0);
  const result = await recordMany(t.db, people[3].id, [courseA, courseB], 90);
  expect(result.get(courseA).progress.completed).toBe(2);
  expect(await rows()).toHaveLength(2);
});
```

- [ ] **Step 3:** `npx vitest run tests/progress-bulk.test.js` — FAIL (`progressFor` is not exported).
- [ ] **Step 4:** In `server/services/progress.js` replace `courseStates` and `recordCompletions` (keep their doc comments' content) with:

```js
const marks = (items) => items.map(() => '?').join(',');

/** The published lessons and the SOPs a learner can open, per course. One query each, whatever the number of courses. */
export async function courseContent(db, courseIds) {
  const content = new Map(courseIds.map((id) => [id, { lessons: [], sops: [] }]));
  if (!courseIds.length) return content;
  const ids = [...content.keys()];
  const lessons = await db.query(
    `SELECT l.course_id, l.id, l.is_required, v.id AS version_id, v.title, vd.mux_asset_id
     FROM lessons l
     JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published'
     LEFT JOIN videos vd ON vd.lesson_version_id = v.id
     WHERE l.course_id IN (${marks(ids)}) ORDER BY l.course_id, l.position, l.id`, ids);
  for (const row of lessons) {
    content.get(row.course_id).lessons.push({ id: row.id, versionId: row.version_id, title: row.title, isRequired: Boolean(row.is_required), assetId: row.mux_asset_id });
  }
  const sops = await db.query(
    `SELECT COALESCE(m.course_id, l.course_id) AS course_id, m.lesson_version_id, m.stored_name
     FROM materials m
     LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
     LEFT JOIN lessons l ON l.id = v.lesson_id
     WHERE m.type = 'sop' AND ((m.lesson_version_id IS NULL AND m.course_id IN (${marks(ids)}))
       OR (m.course_id IS NULL AND l.course_id IN (${marks(ids)}) AND l.published_version_id = v.id))`, [...ids, ...ids]);
  for (const row of sops) content.get(row.course_id).sops.push({ versionId: row.lesson_version_id, storedName: row.stored_name });
  return content;
}

/** What each person has watched, read and completed. Three queries, whatever the number of people. */
export async function personFacts(db, userIds) {
  const facts = new Map(userIds.map((id) => [id, { watched: new Map(), read: new Map(), done: new Set() }]));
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
  return facts;
}

/**
 * THE completion and course-progress rule (FR-PRG-02, FR-PRG-03). Every screen and report gets its figures from here.
 * A lesson is complete if any version of it was completed, or its published version meets the conditions now.
 * The SOPs counted are the ones a learner can open: course SOPs and the published version's own.
 */
function judgeCourse({ lessons, sops }, person, threshold) {
  const states = new Map();
  let completed = 0;
  let total = 0;
  for (const lesson of lessons) {
    const own = sops.filter((s) => s.versionId === null || s.versionId === lesson.versionId);
    const sopsRead = own.filter((s) => person.read.has(s.storedName)).length;
    const hasVideo = lesson.assetId !== null;
    const videoPercent = hasVideo ? person.watched.get(lesson.assetId)?.percent ?? 0 : null;
    const meets = (!hasVideo || videoPercent >= threshold) && sopsRead === own.length;
    const recorded = person.done.has(lesson.id);
    const done = recorded || meets;
    states.set(lesson.id, { completed: done, recorded, meets, versionId: lesson.versionId, videoPercent, sopsRead, sopsTotal: own.length });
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
 * A lesson with neither video nor SOP counts as complete (G6) but is not kept: the person did nothing there, and it
 * is usually only empty while a lead is replacing its SOP. Returns the states it worked from, per course.
 * The caller must have checked that this person can open these courses.
 */
export async function recordMany(db, userId, courseIds, threshold) {
  const results = await progressFor(db, courseIds.map((courseId) => ({ userId, courseId })), threshold);
  const states = new Map(courseIds.map((courseId) => [courseId, results.get(`${userId}:${courseId}`)]));
  for (const { lessons } of states.values()) {
    for (const [lessonId, state] of lessons) {
      if (state.recorded || !state.meets || (state.videoPercent === null && state.sopsTotal === 0)) continue;
      await db.query('INSERT IGNORE INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [userId, lessonId, state.versionId]);
    }
  }
  return states;
}

export async function recordCompletions(db, userId, courseId, threshold) {
  return (await recordMany(db, userId, [courseId], threshold)).get(courseId);
}
```

Course ids passed in must be numbers (they come from the database or `toId`). In `openCourses` (`learning.js`) replace the loop that calls `recordCompletions` per course with one `recordMany(db, user.id, rows.map((r) => r.id), threshold)` and read `progress` from the map.

- [ ] **Step 5:** `npm test` — all pass (the existing progress and learn tests prove the rule did not change).
- [ ] **Step 6:** `git commit -m "M4: one completion rule for one person or many, with a fixed number of queries (FR-PRG-02, FR-PRG-03)"`

---

### Task 2: Who takes what, and a person's own dashboard data (FR-PRG-04, N2, N4)

**Files:** Modify `server/services/learning.js`, `server/routes/progress.js`. Create `server/services/reports.js`, `tests/dashboard.test.js`.

**Interfaces consumed:** Task 1's `courseContent`, `personFacts`, `recordMany`; `LEADS` from `server/services/handover.js`.

**Interfaces produced:**
- `learning.js`: `today() -> 'YYYY-MM-DD'`; `isOverdue(dueDate, progress, on = today()) -> boolean`; `trainingPairs(db, { userIds = null, scopeTeamIds = null, includeLed = false }) -> [{ userId, courseId, dueDate }]`
- `reports.js`: `statusOf(result, dueDate, on) -> 'overdue'|'due_soon'|'in_progress'|'not_started'|'completed'|'optional'`; `STATUSES` (that order); `myTraining(db, user, threshold)`
- `GET /api/progress/me -> { counts: { courses, completed, dueSoon }, courses: [{ id, title, teamId, teamName, progress, dueDate, status }], resume: null | { lessonId, lessonTitle, number, lessonCount, courseId, courseTitle, teamName, lastActivity } }`

- [ ] **Step 1: Failing tests** `tests/dashboard.test.js`

```js
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, assign, day, markFileRead, publish, watch } from './helpers/training.js';

let t, w, admin, learner, leadA;
const q = (sql, params) => t.db.query(sql, params);
let n = 0;

/** A published course with one video lesson per title. */
async function course(teamId, title, lessons = ['One']) {
  const id = await createCourse(t.db, teamId, title);
  const made = [];
  for (const name of lessons) {
    n += 1;
    const lesson = await createLesson(t.db, id, name);
    await addVideo(t.db, lesson.versionId, `as_${n}`);
    await publish(t.db, lesson);
    made.push({ ...lesson, assetId: `as_${n}` });
  }
  return { id, lessons: made };
}
const me = async (client) => (await client.get('/api/progress/me').expect(200)).body;

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, learner, leadA] = await Promise.all([w.admin, w.learner, w.leadA].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['assignments', 'user_bundles', 'courses', 'video_progress', 'material_reads']) await q(`DELETE FROM ${table}`);
});

test('signed out gets 401', async () => {
  await request(t.app).get('/api/progress/me').expect(401);
});

test('lists team and assigned courses, most urgent first (FR-PRG-04, N2)', async () => {
  const done = await course(w.teamA.id, 'Done');
  const fresh = await course(w.teamA.id, 'Fresh');
  const started = await course(w.teamA.id, 'Started', ['One', 'Two']);
  const late = await course(w.teamB.id, 'Late');
  const soon = await course(w.teamB.id, 'Soon');
  await course(w.teamB.id, 'Not mine');
  await watch(t.db, w.learner.id, done.lessons[0].assetId, 100);
  await watch(t.db, w.learner.id, started.lessons[0].assetId, 30);
  await assign(t.db, w.learner.id, late.id, day(-1));
  await assign(t.db, w.learner.id, soon.id, day(7));
  const body = await me(learner);
  expect(body.courses.map((c) => [c.title, c.status])).toEqual([
    ['Late', 'overdue'], ['Soon', 'due_soon'], ['Started', 'in_progress'], ['Fresh', 'not_started'], ['Done', 'completed'],
  ]);
  expect(body.counts).toEqual({ courses: 5, completed: 1, dueSoon: 1 });
  expect(body.courses[0].dueDate).toBe(day(-1));
});

test('due in eight days is not due soon; due today is not overdue', async () => {
  const later = await course(w.teamB.id, 'Later');
  const now = await course(w.teamB.id, 'Today');
  await assign(t.db, w.learner.id, later.id, day(8));
  await assign(t.db, w.learner.id, now.id, day(0));
  expect((await me(learner)).courses.map((c) => [c.title, c.status])).toEqual([['Today', 'due_soon'], ['Later', 'not_started']]);
});

test('an admin sees only what is theirs; a lead sees their own team courses (N2, N4)', async () => {
  await course(w.teamA.id, 'Team A course');
  expect((await me(admin)).courses).toEqual([]);
  expect((await me(leadA)).courses.map((c) => c.title)).toEqual(['Team A course']);
});

test('a course with no required lesson is listed as optional (N6)', async () => {
  const extra = await course(w.teamA.id, 'Extra');
  await q('UPDATE lessons SET is_required = 0 WHERE course_id = ?', [extra.id]);
  const body = await me(learner);
  expect(body.courses[0].status).toBe('optional');
  expect(body.counts.completed).toBe(0);
});

test('resume points at the unfinished lesson touched last, and stores earned completions', async () => {
  const one = await course(w.teamA.id, 'One', ['First', 'Second', 'Third']);
  expect((await me(learner)).resume).toBeNull();
  await watch(t.db, w.learner.id, one.lessons[0].assetId, 100);
  await watch(t.db, w.learner.id, one.lessons[2].assetId, 10);
  await watch(t.db, w.learner.id, one.lessons[1].assetId, 20);
  await q('UPDATE video_progress SET updated_at = ? WHERE mux_asset_id = ?', ['2026-01-01 00:00:00', one.lessons[1].assetId]);
  const body = await me(learner);
  expect(body.resume).toMatchObject({ lessonId: one.lessons[2].lessonId, lessonTitle: 'Third', number: 3, lessonCount: 3, courseTitle: 'One' });
  expect(await q('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [w.learner.id])).toHaveLength(1);
});

test('reading a course SOP resumes at the first unfinished lesson', async () => {
  const sopCourse = await course(w.teamA.id, 'With SOP', ['First', 'Second']);
  const stored = await addSop(t.db, 'course_id', sopCourse.id);
  await markFileRead(t.db, w.learner.id, stored);
  expect((await me(learner)).resume).toMatchObject({ lessonTitle: 'First' });
});
```

- [ ] **Step 2:** run — FAIL (404 from `/api/progress/me`).
- [ ] **Step 3:** In `server/services/learning.js` add `import { LEADS } from './handover.js';`, the code below, and make `withDue` use `isOverdue` (`overdue: isOverdue(dueDate, progress)`).

```js
export const today = () => new Date().toISOString().slice(0, 10);

/** Overdue from the day after the due date (UTC) while a required lesson is not complete (L6). */
export const isOverdue = (dueDate, progress, on = today()) => dueDate !== null && dueDate < on && progress.completed < progress.total;

/**
 * Who is expected to take what (N4): a member of a course's team, or anyone holding the course, with the earliest due
 * date they hold. Only active courses with a published lesson, and nobody deactivated.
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
```

- [ ] **Step 4:** Create `server/services/reports.js`:

```js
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
    const first = lessons.find((l) => !done.get(l.id).completed);
    lessons.forEach((lesson, index) => {
      if (done.get(lesson.id).completed) return;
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
```

In `server/routes/progress.js`:

```js
router.get('/me', async (req, res) => res.json(await myTraining(db, req.auth.user, threshold)));
```

- [ ] **Step 5:** `npm test` — all pass.
- [ ] **Step 6:** `git commit -m "M4: who takes what, and a person's own dashboard figures (FR-PRG-04)"`

---

### Task 3: Overview, report, CSV and team figures (FR-PRG-04, FR-TEAM-01, N1, N3, N5, N8)

**Files:** Modify `server/services/reports.js`, `server/routes/progress.js`. Create `tests/reports.test.js`.

**Interfaces consumed:** `trainingPairs`, `progressFor`, `statusOf`, `manageableTeamIds(db, user)` (admin: every team; lead: led teams), `requireRole`, `toId`.

**Interfaces produced** (a "summary" is `{ people, enrolments, completed, overdue, percent }`; `percent` is completed enrolments of all, floored, `null` when there are none):
- `GET /api/progress/overview` (admin, lead) `-> { totals: summary, teams: [{ id, name, ...summary }], overdue: [{ userId, name, courseId, courseTitle, dueDate }] }` — `teams` are the teams this person manages that have enrolments; `overdue` the five oldest due dates.
- `GET /api/progress/report?teamId&courseId&status&q` (admin, lead) `-> { people: [{ id, name, email, invited, ...summary, courses: [{ id, title, teamName, progress, dueDate, status }] }], courses: [{ id, title, teamName, ...summary }], teams: [{ id, name, ...summary }], options: { teams: [{ id, name }], courses: [{ id, title }] } }` — `people` sorted by most overdue, then name; `options` ignore the filters but not the scope.
- `GET /api/progress/report.csv?` same filters (admin only)
- `GET /api/progress/teams` (any signed-in) `-> { teams: { [teamId]: { kind: 'team', enrolments, completed, percent } | { kind: 'own', completed, total, percent } } }`

- [ ] **Step 1: Failing tests** `tests/reports.test.js`. Set up with `seedWorld`, the `course()` function from `tests/dashboard.test.js` (copy it), and these people: `w.learner` (member of A), `w.leadA`, `w.leadB`, an invited member of A (`createUser(db, { status: 'invited' })` + `addMember`), a deactivated member of A, an outsider with no team who is assigned a team A course. Write these tests, each with exact expected values:
  - signed out 401 on all four; a learner 403 on overview, report and report.csv; a lead 403 on report.csv.
  - lead A's report holds: every taker of team A courses (member, invited member, outsider) and a team B course assigned to a member of A; it does not hold a team B course taken only by team B people, nor lead B. Lead B sees none of team A's people unless on a B course (N1).
  - `options.courses` for lead A never names a team B course that no A member takes.
  - lead A is not listed as a taker of team A's course; after `assign` to lead A they are (N4).
  - the invited person has `invited: true`; the deactivated person is absent (N5); a course with no required lesson is absent (N6).
  - totals: two enrolments, one complete, one overdue gives `{ people: 2, enrolments: 2, completed: 1, overdue: 1, percent: 50 }`.
  - each filter narrows the result: `teamId` (course's team, N8), `courseId`, `status=overdue`, `q` matching part of a name and part of an email, case-insensitive. `status=nonsense`, `teamId=abc` and `q` longer than 100 characters answer 400. A lead filtering by a team or course outside their view gets empty lists, not other people's rows.
  - overview lists at most five overdue, oldest due date first.
  - CSV: status 200, `content-type` starts `text/csv`, `content-disposition` is `attachment; filename="training-progress-<today>.csv"`, `cache-control: no-store`; the first line is `"Name","Email","Account","Course","Team","Required lessons completed","Required lessons","Status","Due date"`; a person named `=HYPERLINK("x")` appears as `"'=HYPERLINK(""x"")"`; the same for names starting `+`, `-`, `@` and a tab; filters apply.
  - `/teams`: admin gets `kind: 'team'` for every team with enrolments; lead A gets `team` for A and nothing for B; the learner gets `own` for A with their own lesson counts and nothing for B.
  - report and overview store nothing in `lesson_progress` (N7).
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3:** Add to `server/services/reports.js` (add `progressFor` to the progress import and `import { manageableTeamIds } from './permissions.js';`):

```js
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

/** One row per person and course this viewer may see (N1), without courses that have nothing required (N6). */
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
    courses: groupBy(all, 'courseId').map(([id, list]) => ({ id, title: list[0].courseTitle })).sort((a, b) => a.title.localeCompare(b.title)),
  };
  return { people, courses, teams: teamSummaries(rows), options };
}

const STATUS_WORDS = { overdue: 'Overdue', due_soon: 'Due soon', in_progress: 'In progress', not_started: 'Not started', completed: 'Completed' };
// A cell a spreadsheet would run as a formula is given a leading apostrophe.
const cell = (value) => {
  const text = String(value ?? '');
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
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
  return `﻿${lines.map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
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
```

In `server/routes/progress.js` (import `requireRole`, `toId`, `today` and the functions):

```js
const managers = requireRole('admin', 'team_lead');

/** Returns the filters, or null when one is not understood. */
function readFilters({ teamId, courseId, status, q }) {
  const filters = {};
  if (teamId) { filters.teamId = toId(teamId); if (!filters.teamId) return null; }
  if (courseId) { filters.courseId = toId(courseId); if (!filters.courseId) return null; }
  if (status) { if (!STATUSES.slice(0, -1).includes(status)) return null; filters.status = status; }
  if (q) { if (typeof q !== 'string' || q.length > 100) return null; filters.q = q.trim(); }
  return filters;
}
const badFilter = (res) => res.status(400).json({ error: 'That filter was not understood.' });

router.get('/teams', async (req, res) => res.json(await teamProgress(db, req.auth.user, threshold)));
router.get('/overview', managers, async (req, res) => res.json(await overview(db, req.auth.user, threshold)));
router.get('/report', managers, async (req, res) => {
  const filters = readFilters(req.query);
  return filters ? res.json(await report(db, req.auth.user, filters, threshold)) : badFilter(res);
});
router.get('/report.csv', requireRole('admin'), async (req, res) => {
  const filters = readFilters(req.query);
  if (!filters) return badFilter(res);
  res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="training-progress-${today()}.csv"` });
  return res.type('text/csv').send(await reportCsv(db, req.auth.user, filters, threshold));
});
```

- [ ] **Step 4:** `npm test` — all pass.
- [ ] **Step 5:** `git commit -m "M4: progress reports, CSV export and team figures with a lead's scope (FR-PRG-04, FR-TEAM-01)"`

---

### Task 4: The Dashboard screen (FR-PRG-04, N2, N3)

**Files:** Rewrite `client/src/pages/Home.jsx`. Create `client/src/components/StatusPill.jsx`, `client/src/components/dashboard/ResumeCard.jsx`, `TrainingList.jsx`, `Overview.jsx`.

**Interfaces consumed:** `GET /api/progress/me`, `GET /api/progress/overview` (admins and leads only). Layout follows `docs/design/learner_dashboard/screen.png` (look at it; do not copy its HTML). Reuse `ProgressBar`, `DueDate` and `dayText`, `States.jsx`, `ui.js`, `useAuth`, `firstName`.

**Interfaces produced:** `StatusPill({ status })` for `overdue` "Overdue" (amber, with icon, colours from CLAUDE.md), `due_soon` "Due soon", `in_progress` "In progress", `not_started` "Not started", `completed` "Completed", `optional` "No required lessons". The word always shows; colour only supports it.

- [ ] Heading "Welcome back, <first name>", then three counts: "N courses", "N completed", "N due this week", each as text a screen reader reads in that order.
- [ ] `ResumeCard`, only when `resume` is not null: team, course title, "Lesson 3 of 5: <lesson title>", course progress (from the matching entry in `courses`), "Last activity <day>" (`dayText`), and a "Resume lesson" link to `/lessons/:lessonId` whose accessible name includes the lesson title.
- [ ] `TrainingList`: heading "Your training"; one row per course in the server's order: `StatusPill`, team, title, `DueDate` (`overdue={status === 'overdue'}`), `ProgressBar`, and a link to `/courses/:id` worded "Start course" (not started), "Review" (completed) or "Continue", with the title in `sr-only` text. Empty: "No training yet" / "Courses appear here when training is published for your teams or assigned to you."
- [ ] `Overview` for `admin` and `team_lead`, below the person's own training, under the heading "Your team's progress" (lead) or "Everyone's progress" (admin): three figures ("N people with training", "N% of courses completed", "N overdue"); completion per team (name, percent in words, `<progress>`, "N overdue"); "Most overdue" with up to five lines "<name>: <course>, was due <date>" and a link "Open Analytics" to `/progress`. With no enrolments: "No training to report yet."
- [ ] The two requests load and fail independently: a failed overview shows its own error with a retry and leaves the person's training usable.
- [ ] Learners never request the overview.
- [ ] Build to a scratch folder; check in a headless browser as learner, lead and admin at 360px and 1280px, keyboard only, with no console errors from this screen.
- [ ] `git commit -m "M4: the dashboard with resume, your training and the overview (FR-PRG-04)"`

---

### Task 5: Analytics screen and team cards (FR-PRG-04, FR-TEAM-01, N3, N8)

**Files:** Create `client/src/pages/Analytics.jsx` (and `client/src/components/analytics/*` if it grows past about 150 lines). Modify `client/src/App.jsx` (route `progress`), `client/src/components/AppShell.jsx` (item `{ to: '/progress', label: 'Analytics', icon: 'monitoring' }` in "Leads and admins", after Assignments), `client/src/pages/Teams.jsx`.

**Interfaces consumed:** `GET /api/progress/report` and `report.csv` with `teamId`, `courseId`, `status`, `q`; `GET /api/progress/teams`; `StatusPill` from Task 4.

Follow the tab pattern (arrow keys) and the table/card patterns of `client/src/pages/Assignments.jsx` and `People.jsx`.

- [ ] Page heading "Analytics". Learners see `NoAccess` and make no request.
- [ ] Filters above the tabs: "Course team" select, "Course" select, "Status" select (All, Overdue, Due soon, In progress, Not started, Completed), "Search by name or email". The filters are kept in the address (`useSearchParams`) so a view can be reloaded and shared. Typing waits 300 ms before asking. While a new answer loads, the old one stays on screen, and an answer to an older request never replaces a newer one. A "Clear filters" button appears when any is set.
- [ ] Tabs **People** (default), **Courses**, **Teams**. People: one row per person with name, "Invited" when so, "N of M courses completed", "N overdue" in the warning colours; a button (with `aria-expanded`) shows their courses: title, team, `StatusPill`, "N of M lessons", due date. Courses and Teams: name, "N people", "N% completed", `<progress>`, "N overdue".
- [ ] A short line announces the result to screen readers (`role="status"`): "12 people" (or courses, teams).
- [ ] Admins only: a link "Export CSV" to `/api/progress/report.csv` carrying the current filters.
- [ ] Empty states: "No training to report yet" when there are no filters; "Nothing matches these filters" with "Clear filters" otherwise.
- [ ] Teams screen: after loading teams, ask `/progress/teams`; on each card with an entry show, for `team`, "Team progress: N% (X of Y courses finished across the team)", and for `own`, "Your progress: X of Y required lessons (N%)", each with `<progress>`. If the request fails, the cards still show, without progress.
- [ ] Build to a scratch folder; headless browser as admin and lead at 360px and 1280px, keyboard only, including the CSV download; no console errors from these screens.
- [ ] `git commit -m "M4: the Analytics screen with filters and CSV export, and progress on team cards (FR-PRG-04, FR-TEAM-01)"`

---

### Task 6: Documents, speed check and whole-slice check

- [ ] **Spec** `docs/requirements.md`: FR-PRG-04 → "Dashboards show progress to admins (everyone), team leads (courses of their teams, and their members on any course) and learners (self), with filters and overdue status"; check the section 4 row for viewing progress and the section 11 `/api/progress` row say the same; section 7 Dashboard row adds the admin and lead overview. Change nothing else. List every changed sentence in the report.
- [ ] **Roadmap** (task 4.7 done, decisions N1 to N9, M4 complete apart from developer review), **README** and **CLAUDE.md** (`reports.js`, `trainingPairs` is the rule for who is expected to take a course, the new endpoints and screens; the SOP and quiz design is next).
- [ ] **Speed check** on your own throwaway database: 300 people in 6 teams, 24 courses of 5 video lessons each, progress rows for about half. Time `/api/progress/report`, `/overview` and `/me` five times each and report the figures. The spec asks for under 500 ms for 95% of requests (excluding AI and uploads); if a report is slower, say so with where the time goes. Remove the database afterwards.
- [ ] `npm test` three times in a row; build to scratch.
- [ ] **Browser check** (throwaway database, own settings file, port 3200, removed afterwards): a learner with an overdue and a half-watched course sees them in order and resumes; a lead sees their member as overdue in Analytics and not another team's people; an admin filters by status and exports a CSV that opens with the same rows. Say what was not checked.
- [ ] `git commit -m "M4: spec, roadmap and docs for the dashboard and analytics (FR-PRG-04)"`
