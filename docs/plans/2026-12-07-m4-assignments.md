# M4 slice 3: Assignments, Bundles and Due Dates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins and team leads assign courses and bundles, with optional due dates; assigned people can open that training and see when it is due.

**Architecture:** Four new tables. One service (`server/services/assignments.js`) holds who may assign what to whom and how a change is applied; `server/services/learning.js` keeps the only access rule, widened to include assignments; two management routers sit on top.

**Tech Stack:** Node.js 22, Express 5, mysql2 (MariaDB 10.4 locally), React 19, Vitest and Supertest.

## Global Constraints

- Spec `docs/requirements.md` wins; Task 7 changes it for the developer's decisions of 7 December 2026 (L1, L2).
- FR-ASN-01: "assigns or removes courses and bundles for people, with an optional due date"; "Access changes on the next request; progress is kept after removal".
- FR-ASN-02: "Bundles can be applied to all current members of a team"; "No duplicate assignments are created; courses added to a bundle later reach its holders".
- FR-ADM-02: "Admin selects courses or bundles while inviting a person"; "Training is available at first login".
- Spec section 10: "If due dates differ, the earliest applies."
- Access is denied unless a rule allows it. Learners get 403 on management endpoints; anything the person may not see or manage answers 404; signed out 401. Every new endpoint has cross-team and out-of-scope tests.
- Assigning gives the right to open published content only, never to manage it.
- Audit assignments, bundle changes and deletions. Parameterised queries only. Migrations safe to repeat; never edit 001 to 006.
- Screens: loading, empty, error and no-access states; from 360px; WCAG 2.1 AA; status in words as well as colour; no inline styles (the page's security policy blocks them).
- **Never open, print or copy any `.env` file.** Do not run `npm run dev:api`, `worker` or `migrate`. Tests need none of it.
- The developer's app is running on port 3300 from this folder: do not write `client/dist` (build with `npx vite build --outDir <scratch folder> --emptyOutDir`).
- Tests from PowerShell: `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"; npm test`. No new packages. Do not push. Cite requirement IDs.

## Decisions

| ID | Decision | Source |
| --- | --- | --- |
| L1 | Team leads assign training to members of the teams they lead (themselves included): any active course that has a published lesson, and any course of their own teams. | Developer, 7 December |
| L2 | Leads create and edit bundles for teams they lead. Admins create company-wide bundles and manage all of them. Leads can assign company-wide bundles and their own teams' bundles. | Developer, 7 December |
| L3 | A lead cannot change or remove an assignment that an admin made. | This plan |
| L4 | A lead can change or delete their team's bundle only while everyone holding it is on a team they lead and was not given it by an admin. Otherwise an admin must. (Editing a bundle changes what its holders can open.) | This plan |
| L5 | One direct assignment per person and course, and one holding per person and bundle. Assigning again changes the due date. Applying a bundle to a team never changes an existing due date. | FR-ASN-02 |
| L6 | The earliest due date from any route applies. A course is overdue from the day after that date (UTC) while a required lesson is not complete. | Spec section 10; developer approved |
| L7 | Applying a bundle reaches the team's current members only. | Developer approved |
| L8 | Training stays with a person who leaves a team. The old team's leads can no longer change it; admins can. | Developer, 7 December |
| L9 | A course with nothing published can be assigned by those who may; it appears once a lesson is published. Removing a course from a bundle, or deleting a bundle, ends access through it; progress is kept. | Developer approved |
| L10 | Not in this slice: dashboard, analytics, assignment or reminder emails. | Developer approved |
| L11 | When a team is left with no lead (a lead is deactivated, removed from the team or stops being its lead), its courses stay with the team, active admins are emailed, and the Teams screen shows that it has no lead until an admin appoints one. A lead who is only invited still counts as a lead. | Developer, 7 December (the invited-lead rule is this plan's) |
| L12 | A departing lead's team bundles and assignments stay in place. The team's other leads manage them; with none, admins do. | Developer, 7 December |

## File Structure

| File | Responsibility |
| --- | --- |
| `migrations/007_assignments.sql` (new) | `bundles`, `bundle_courses`, `assignments`, `user_bundles` |
| `server/services/assignments.js` (new) | Scope (who may assign what to whom), set and revoke, due dates |
| `server/routes/assignments.js`, `server/routes/bundles.js` (new) | `/api/assignments`, `/api/bundles` |
| `server/services/learning.js` | Access through assignments; due date and overdue |
| `server/routes/users.js` | Training chosen at invite |
| `client/src/pages/Assignments.jsx`, `client/src/components/assignments/*` (new) | Management screen |

---

### Task 1: Tables, the assigning rules and `/api/assignments` (FR-ASN-01, L1, L3, L5)

**Files:** Create `migrations/007_assignments.sql`, `server/services/assignments.js`, `server/routes/assignments.js`, `tests/assignments.test.js`. Modify `server/app.js`, `tests/migrate.test.js`.

**Interfaces produced:**
- `parseDueDate(value) -> 'YYYY-MM-DD' | null | undefined` (undefined = invalid)
- `scopeFor(db, user) -> { userId, isAdmin, teamIds }`
- `assignablePerson(db, scope, rawId) -> { id } | null`
- `assignableCourse(db, scope, rawId) -> { id } | null`
- `visibleBundle(db, scope, rawId) -> { id, name, team_id } | null`
- `setHolding(tx, kind, { scope, userId, targetId, dueDate, keepDate }) -> 'created' | 'updated' | 'kept' | 'locked'`
- `removeHolding(tx, kind, { scope, userId, targetId }) -> 'removed' | 'none' | 'locked'` (`kind` is `'course'` or `'bundle'`)
- `lockPerson(tx, userId)`
- `GET /api/assignments/options` → `{ courses: [{ id, title, teamName, published }], bundles: [{ id, name, teamId, teamName, courseIds, editable }], teams: [{ id, name }] }`
- `GET /api/assignments/people` → `{ people: [{ id, name, email, status, teams: [string], courses: [{ courseId, title, dueDate, canChange }], bundles: [{ bundleId, name, dueDate, canChange }] }] }`
- `PUT|DELETE /api/assignments/users/:userId/courses/:courseId`, `PUT|DELETE /api/assignments/users/:userId/bundles/:bundleId` (PUT body `{ dueDate }`)

- [ ] **Step 1: Failing tests** `tests/assignments.test.js`

```js
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadA, leadB, learner, memberB, courseA, courseB, unpublishedB;
const q = (sql, params) => t.db.query(sql, params);
async function published(teamId, title) {
  const courseId = await createCourse(t.db, teamId, title);
  const { lessonId, versionId } = await createLesson(t.db, courseId);
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
  return courseId;
}
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  memberB = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, memberB.id);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['assignments', 'user_bundles', 'bundles', 'courses']) await q(`DELETE FROM ${table}`);
  courseA = await published(w.teamA.id, 'Course A');
  courseB = await published(w.teamB.id, 'Course B');
  unpublishedB = await createCourse(t.db, w.teamB.id, 'Secret plan B');
});

const url = (userId, courseId) => `/api/assignments/users/${userId}/courses/${courseId}`;
const rows = () => q("SELECT user_id, course_id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, by_admin, revoked_at FROM assignments ORDER BY id");

describe('who may assign what to whom (FR-ASN-01, L1)', () => {
  test('a lead assigns any published course to their member, with a due date, and it is audited', async () => {
    const res = await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    expect(res.status).toBe(200);
    expect(await rows()).toEqual([{ user_id: w.learner.id, course_id: courseB, due: '2027-01-15', by_admin: 0, revoked_at: null }]);
    const [entry] = await q("SELECT details FROM audit_log WHERE action = 'assignment.set' ORDER BY id DESC LIMIT 1");
    expect(String(entry.details)).toContain(String(courseB));
  });

  test('refused: another team\'s member, an unpublished course of another team, learners and signed out', async () => {
    expect((await leadA.put(url(memberB.id, courseA), {})).status).toBe(404);
    expect((await leadA.put(url(w.learner.id, unpublishedB), {})).status).toBe(404);
    expect((await leadB.put(url(w.learner.id, courseB), {})).status).toBe(404);
    expect((await learner.put(url(w.learner.id, courseB), {})).status).toBe(403);
    expect((await request(t.app).put(url(w.learner.id, courseB)).send({})).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  test('an admin may assign anything to anyone, and a lead their own unpublished course', async () => {
    expect((await admin.put(url(memberB.id, unpublishedB), {})).status).toBe(200);
    expect((await leadB.put(url(memberB.id, unpublishedB), {})).status).toBe(409);   // the admin's assignment (L3)
    expect((await leadB.put(url(memberB.id, courseB), {})).status).toBe(200);
  });

  test('a bad date is 400', async () => {
    for (const dueDate of ['soon', '2027-02-30', '01/02/2027', 5]) expect((await admin.put(url(w.learner.id, courseA), { dueDate })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});

describe('changing and removing (FR-ASN-01, L3, L5)', () => {
  test('assigning again changes the date and creates no second row; removal keeps the row', async () => {
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    await leadA.put(url(w.learner.id, courseB), { dueDate: null });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0].due).toBeNull();
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(204);
    expect((await rows())[0].revoked_at).not.toBeNull();
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(404);
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-03-01' });
    expect((await rows())[0]).toMatchObject({ due: '2027-03-01', revoked_at: null });
  });

  test('a lead cannot change or remove what an admin assigned', async () => {
    await admin.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    expect((await leadA.put(url(w.learner.id, courseB), { dueDate: '2028-01-01' })).status).toBe(409);
    expect((await leadA.delete(url(w.learner.id, courseB))).status).toBe(409);
    expect((await rows())[0]).toMatchObject({ due: '2027-01-15', by_admin: 1, revoked_at: null });
  });
});

describe('what the screens receive', () => {
  test('a lead sees their own members only, with what they may change', async () => {
    await admin.put(url(w.learner.id, courseA), {});
    await leadA.put(url(w.learner.id, courseB), { dueDate: '2027-01-15' });
    const { body, text } = await leadA.get('/api/assignments/people');
    expect(body.people.map((p) => p.id).sort()).toEqual([w.leadA.id, w.learner.id].sort());
    const person = body.people.find((p) => p.id === w.learner.id);
    expect(person.courses).toEqual(expect.arrayContaining([
      { courseId: courseA, title: 'Course A', dueDate: null, canChange: false },
      { courseId: courseB, title: 'Course B', dueDate: '2027-01-15', canChange: true },
    ]));
    expect(text).not.toContain(memberB.email);
  });

  test('options list what the person may assign, and no unpublished course of another team', async () => {
    const mine = await leadA.get('/api/assignments/options');
    expect(mine.body.courses.map((c) => c.title).sort()).toEqual(['Course A', 'Course B']);
    expect(mine.body.teams.map((x) => x.id)).toEqual([w.teamA.id]);
    expect(mine.text).not.toContain('Secret plan B');
    expect((await admin.get('/api/assignments/options')).body.courses).toHaveLength(3);
    expect((await learner.get('/api/assignments/options')).status).toBe(403);
  });
});
```

Bundle holdings (`/users/:userId/bundles/:bundleId`) are tested in Task 2, where bundles can be created.

- [ ] **Step 2:** run — FAIL.

- [ ] **Step 3:** `migrations/007_assignments.sql`

```sql
-- A bundle with no team is company-wide (admins). A team bundle belongs to that team's leads (L2).
CREATE TABLE IF NOT EXISTS bundles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  team_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT bundles_team_fk FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
  CONSTRAINT bundles_creator_fk FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS bundle_courses (
  bundle_id BIGINT UNSIGNED NOT NULL,
  course_id BIGINT UNSIGNED NOT NULL,
  position INT UNSIGNED NOT NULL,
  PRIMARY KEY (bundle_id, course_id),
  KEY bundle_courses_course (course_id),
  CONSTRAINT bundle_courses_bundle_fk FOREIGN KEY (bundle_id) REFERENCES bundles (id) ON DELETE CASCADE,
  CONSTRAINT bundle_courses_course_fk FOREIGN KEY (course_id) REFERENCES courses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  course_id BIGINT UNSIGNED NOT NULL,
  due_date DATE NULL,
  by_admin TINYINT(1) NOT NULL DEFAULT 0,
  assigned_by BIGINT UNSIGNED NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY assignments_person_course (user_id, course_id),
  KEY assignments_course (course_id),
  CONSTRAINT assignments_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT assignments_course_fk FOREIGN KEY (course_id) REFERENCES courses (id) ON DELETE CASCADE,
  CONSTRAINT assignments_by_fk FOREIGN KEY (assigned_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_bundles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  bundle_id BIGINT UNSIGNED NOT NULL,
  due_date DATE NULL,
  by_admin TINYINT(1) NOT NULL DEFAULT 0,
  assigned_by BIGINT UNSIGNED NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY user_bundles_person_bundle (user_id, bundle_id),
  KEY user_bundles_bundle (bundle_id),
  CONSTRAINT user_bundles_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT user_bundles_bundle_fk FOREIGN KEY (bundle_id) REFERENCES bundles (id) ON DELETE CASCADE,
  CONSTRAINT user_bundles_by_fk FOREIGN KEY (assigned_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Add the file and the four table names (sorted) to `tests/migrate.test.js`.

- [ ] **Step 4:** `server/services/assignments.js`

```js
import { toId } from '../validate.js';
import { manageableTeamIds } from './permissions.js';

const HOLDINGS = { course: { table: 'assignments', column: 'course_id' }, bundle: { table: 'user_bundles', column: 'bundle_id' } };
const marks = (items) => items.map(() => '?').join(',');

/** A date as YYYY-MM-DD, null for none, undefined when it is not a real date. */
export function parseDueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

/** Who this person may assign for (L1): an admin everyone, a lead the teams they lead. */
export async function scopeFor(db, user) {
  return { userId: user.id, isAdmin: user.role === 'admin', teamIds: await manageableTeamIds(db, user) };
}

export async function assignablePerson(db, scope, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const inScope = scope.isAdmin ? '1 = 1'
    : scope.teamIds.length ? `EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id IN (${marks(scope.teamIds)}))` : '1 = 0';
  const [row] = await db.query(`SELECT u.id FROM users u WHERE u.id = ? AND u.status <> 'deactivated' AND ${inScope}`,
    [id, ...(scope.isAdmin ? [] : scope.teamIds)]);
  return row ?? null;
}

/** SQL for the courses in scope: an admin any active course; a lead published ones and their own teams'. */
export function courseScope(scope) {
  const published = `EXISTS (SELECT 1 FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published' WHERE l.course_id = c.id)`;
  if (scope.isAdmin) return { where: "c.status = 'active'", params: [], published };
  const own = scope.teamIds.length ? `c.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  return { where: `c.status = 'active' AND (${own} OR ${published})`, params: [...scope.teamIds], published };
}

export async function assignableCourse(db, scope, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const { where, params } = courseScope(scope);
  const [row] = await db.query(`SELECT c.id FROM courses c WHERE c.id = ? AND ${where}`, [id, ...params]);
  return row ?? null;
}

/** A bundle this person may see and assign: company-wide ones and their teams' (admins: all). */
export async function visibleBundle(db, scope, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query('SELECT id, name, team_id FROM bundles WHERE id = ?', [id]);
  if (!row) return null;
  return scope.isAdmin || row.team_id === null || scope.teamIds.includes(row.team_id) ? row : null;
}

/** First statement of every transaction that changes one person's training, so two changes cannot cross. */
export const lockPerson = (tx, userId) => tx.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);

/** Gives or changes a holding. `kind` is 'course' or 'bundle'. Call after lockPerson. */
export async function setHolding(tx, kind, { scope, userId, targetId, dueDate, keepDate = false }) {
  const { table, column } = HOLDINGS[kind];
  const [row] = await tx.query(`SELECT id, by_admin, revoked_at FROM ${table} WHERE user_id = ? AND ${column} = ?`, [userId, targetId]);
  const byAdmin = scope.isAdmin ? 1 : 0;
  if (!row) {
    await tx.query(`INSERT INTO ${table} (user_id, ${column}, due_date, by_admin, assigned_by) VALUES (?, ?, ?, ?, ?)`, [userId, targetId, dueDate, byAdmin, scope.userId]);
    return 'created';
  }
  if (row.revoked_at === null) {
    if (row.by_admin && !scope.isAdmin) return 'locked';                  // L3
    if (keepDate) return 'kept';                                          // L5: applying a bundle never changes a date
  }
  await tx.query(`UPDATE ${table} SET due_date = ?, by_admin = ?, assigned_by = ?, revoked_at = NULL WHERE id = ?`, [dueDate, byAdmin, scope.userId, row.id]);
  return row.revoked_at === null ? 'updated' : 'created';
}

export async function removeHolding(tx, kind, { scope, userId, targetId }) {
  const { table, column } = HOLDINGS[kind];
  const [row] = await tx.query(`SELECT id, by_admin FROM ${table} WHERE user_id = ? AND ${column} = ? AND revoked_at IS NULL`, [userId, targetId]);
  if (!row) return 'none';
  if (row.by_admin && !scope.isAdmin) return 'locked';
  await tx.query(`UPDATE ${table} SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ?`, [row.id]);
  return 'removed';
}
```

- [ ] **Step 5:** `server/routes/assignments.js`

```js
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { assignableCourse, assignablePerson, courseScope, lockPerson, parseDueDate, removeHolding, scopeFor, setHolding, visibleBundle } from '../services/assignments.js';
import { audit } from '../services/audit.js';
import { listBundles } from '../services/bundles.js';

const marks = (items) => items.map(() => '?').join(',');
const LOCKED = 'An administrator assigned this, so only an administrator can change it.';
const KINDS = [{ kind: 'course', path: 'courses', find: assignableCourse }, { kind: 'bundle', path: 'bundles', find: visibleBundle }];

export function assignmentsRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));
  router.use(async (req, _res, next) => { req.scope = await scopeFor(db, req.auth.user); next(); });
  const missing = (res) => res.status(404).json({ error: 'Not found.' });

  router.get('/options', async (req, res) => {
    const { scope } = req;
    const { where, params, published } = courseScope(scope);
    const courses = await db.query(
      `SELECT c.id, c.title, t.name AS team_name, ${published} AS published FROM courses c JOIN teams t ON t.id = c.team_id WHERE ${where} ORDER BY t.name, c.title, c.id`, params);
    const teams = scope.teamIds.length ? await db.query(`SELECT id, name FROM teams WHERE id IN (${marks(scope.teamIds)}) ORDER BY name`, scope.teamIds) : [];
    res.json({
      courses: courses.map((c) => ({ id: c.id, title: c.title, teamName: c.team_name, published: Boolean(Number(c.published)) })),
      bundles: await listBundles(db, scope),
      teams,
    });
  });

  router.get('/people', async (req, res) => {
    const { scope } = req;
    if (!scope.isAdmin && !scope.teamIds.length) return res.json({ people: [] });
    const teamFilter = scope.isAdmin ? '' : `AND tm.team_id IN (${marks(scope.teamIds)})`;
    const params = scope.isAdmin ? [] : scope.teamIds;
    const memberships = await db.query(`SELECT tm.user_id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE 1 = 1 ${teamFilter} ORDER BY t.name`, params);
    const ids = [...new Set(memberships.map((m) => m.user_id))];
    if (!scope.isAdmin && !ids.length) return res.json({ people: [] });
    const users = await db.query(
      `SELECT id, name, email, status FROM users WHERE status <> 'deactivated' ${scope.isAdmin ? '' : `AND id IN (${marks(ids)})`} ORDER BY name, email`,
      scope.isAdmin ? [] : ids);
    if (!users.length) return res.json({ people: [] });
    const userIds = users.map((u) => u.id);
    const courses = await db.query(
      `SELECT a.user_id, a.course_id, c.title, DATE_FORMAT(a.due_date, '%Y-%m-%d') AS due, a.by_admin FROM assignments a JOIN courses c ON c.id = a.course_id
       WHERE a.revoked_at IS NULL AND a.user_id IN (${marks(userIds)}) ORDER BY c.title`, userIds);
    const bundles = await db.query(
      `SELECT ub.user_id, ub.bundle_id, b.name, DATE_FORMAT(ub.due_date, '%Y-%m-%d') AS due, ub.by_admin FROM user_bundles ub JOIN bundles b ON b.id = ub.bundle_id
       WHERE ub.revoked_at IS NULL AND ub.user_id IN (${marks(userIds)}) ORDER BY b.name`, userIds);
    const canChange = (row) => scope.isAdmin || !row.by_admin;
    return res.json({
      people: users.map((u) => ({
        id: u.id, name: u.name, email: u.email, status: u.status,
        teams: memberships.filter((m) => m.user_id === u.id).map((m) => m.name),
        courses: courses.filter((a) => a.user_id === u.id).map((a) => ({ courseId: a.course_id, title: a.title, dueDate: a.due, canChange: canChange(a) })),
        bundles: bundles.filter((a) => a.user_id === u.id).map((a) => ({ bundleId: a.bundle_id, name: a.name, dueDate: a.due, canChange: canChange(a) })),
      })),
    });
  });

  for (const { kind, path, find } of KINDS) {
    const url = `/users/:userId/${path}/:targetId`;

    router.put(url, async (req, res) => {
      const { scope } = req;
      const person = await assignablePerson(db, scope, req.params.userId);
      const target = person ? await find(db, scope, req.params.targetId) : null;
      if (!target) return missing(res);
      const dueDate = parseDueDate(req.body?.dueDate);
      if (dueDate === undefined) return res.status(400).json({ error: 'The due date must be a real date, as YYYY-MM-DD.' });
      const outcome = await db.transaction(async (tx) => {
        await lockPerson(tx, person.id);
        const result = await setHolding(tx, kind, { scope, userId: person.id, targetId: target.id, dueDate });
        if (result !== 'locked') await audit(tx, scope.userId, 'assignment.set', 'user', person.id, { [`${kind}Id`]: target.id, dueDate });
        return result;
      });
      if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
      return res.json({ [`${kind}Id`]: target.id, dueDate });
    });

    // Removing needs only the person to be in scope and an active holding: the course may be archived by now.
    router.delete(url, async (req, res) => {
      const { scope } = req;
      const person = await assignablePerson(db, scope, req.params.userId);
      const targetId = Number(req.params.targetId);
      if (!person || !Number.isInteger(targetId)) return missing(res);
      const outcome = await db.transaction(async (tx) => {
        await lockPerson(tx, person.id);
        const result = await removeHolding(tx, kind, { scope, userId: person.id, targetId });
        if (result === 'removed') await audit(tx, scope.userId, 'assignment.revoke', 'user', person.id, { [`${kind}Id`]: targetId });
        return result;
      });
      if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
      return outcome === 'removed' ? res.status(204).end() : missing(res);
    });
  }

  return router;
}
```

`listBundles(db, scope)` comes from `server/services/bundles.js`; create it in this task with just that function (Task 2 adds to it):

```js
const marks = (items) => items.map(() => '?').join(',');

/** The bundles this person may see, with their courses and whether they may edit them (admins: all; leads: L2). */
export async function listBundles(db, scope) {
  const own = scope.teamIds.length ? `b.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  const bundles = await db.query(
    `SELECT b.id, b.name, b.team_id, t.name AS team_name FROM bundles b LEFT JOIN teams t ON t.id = b.team_id
     ${scope.isAdmin ? '' : `WHERE b.team_id IS NULL OR ${own}`} ORDER BY b.name, b.id`, scope.isAdmin ? [] : scope.teamIds);
  if (!bundles.length) return [];
  const courses = await db.query(`SELECT bundle_id, course_id FROM bundle_courses WHERE bundle_id IN (${marks(bundles)}) ORDER BY position`, bundles.map((b) => b.id));
  return bundles.map((b) => ({
    id: b.id, name: b.name, teamId: b.team_id, teamName: b.team_name,
    courseIds: courses.filter((c) => c.bundle_id === b.id).map((c) => c.course_id),
    editable: scope.isAdmin || (b.team_id !== null && scope.teamIds.includes(b.team_id)),
  }));
}
```

In `server/app.js` add `app.use('/api/assignments', assignmentsRouter({ db }));` before the `/api` 404.

- [ ] **Step 6:** `npx vitest run tests/assignments.test.js tests/migrate.test.js` then `npm test` — PASS.
- [ ] **Step 7:** `git commit -m "M4: admins and team leads assign courses with due dates (FR-ASN-01)"`

---

### Task 2: Bundles (FR-ASN-02, L2, L4, L5, L7)

**Files:** Create `server/routes/bundles.js`, `tests/bundles.test.js`. Modify `server/services/bundles.js`, `server/app.js`.

**Interfaces produced:**
- `POST /api/bundles` `{ name, courseIds, teamId }` → 201 `{ bundle }` (admins: `teamId` null or any team; leads: a team they lead, required)
- `PATCH /api/bundles/:id` `{ name?, courseIds? }` → `{ bundle }`
- `DELETE /api/bundles/:id` `{ confirm: true }` → 204
- `POST /api/bundles/:id/apply` `{ teamId, dueDate }` → `{ assigned, alreadyHad, skipped }`
- `lockedForLead(db, scope, bundleId) -> boolean` (L4)

Rules the code must follow:
- Name: 1 to 120 characters after trimming (`cleanName`). `courseIds`: a list of at most 100 distinct ids; every **newly added** id must pass `assignableCourse`; ids already in the bundle may stay.
- A bundle the person cannot see: 404. A company-wide bundle edited or deleted by a lead: 403. A team bundle locked by L4: 409 "Someone was given this bundle by an administrator, or is no longer on your team. Ask an administrator to change it."
- L4 query (true means locked for a lead):

```js
export async function lockedForLead(db, scope, bundleId) {
  const own = scope.teamIds.length ? `tm.team_id IN (${scope.teamIds.map(() => '?').join(',')})` : '1 = 0';
  const rows = await db.query(
    `SELECT 1 FROM user_bundles ub WHERE ub.bundle_id = ? AND ub.revoked_at IS NULL
       AND (ub.by_admin = 1 OR NOT EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = ub.user_id AND ${own})) LIMIT 1`,
    [bundleId, ...scope.teamIds]);
  return rows.length > 0;
}
```

- Edit and delete run in a transaction whose first statement is `SELECT id FROM bundles WHERE id = ? FOR UPDATE`, and check L4 inside it. Assigning a bundle (`PUT /api/assignments/.../bundles/:id` and apply) must also lock the bundle row first (`FOR UPDATE`), then the person, so a lead cannot edit a bundle while an admin is assigning it. Add that bundle lock to `server/routes/assignments.js` for `kind === 'bundle'`. Lock order everywhere: bundle row, then user rows in ascending id.
- Apply: `teamId` must be in the person's scope (404 otherwise). Members with status not `deactivated`, ascending id. For each, `setHolding(tx, 'bundle', { ..., keepDate: true })`: `created` counts as assigned, `kept` and `updated` as alreadyHad, `locked` as skipped. One audit entry `bundle.apply` with the counts and team.
- Audit `bundle.create`, `bundle.update` (changed fields and course ids), `bundle.delete` (name, number of holders).

- [ ] **Step 1: Failing tests** `tests/bundles.test.js`, with the same setup as `tests/assignments.test.js`. Cover, each as its own test with these expectations:
  - a lead creates a team bundle with a published course of another team (201, `teamId` their team, `editable: true`); with `teamId` of another team 404; without `teamId` 400; with an unpublished course of another team 404; learner 403; signed out 401.
  - an admin creates a company-wide bundle (`teamId: null`); a lead sees it with `editable: false`, gets 403 on PATCH and DELETE, and may assign it to their member (200).
  - another team's lead does not see a team bundle: 404 on PATCH, DELETE, apply and assign.
  - apply to a team: every member gets it once (`assigned` = members), applying again gives `assigned: 0`, `alreadyHad` = members and leaves their due dates unchanged; a deactivated member gets nothing; a person who joins afterwards has nothing (L7); a lead cannot apply to a team they do not lead (404).
  - L4: after an admin assigns the lead's team bundle to someone, the lead gets 409 on PATCH and DELETE and nothing changes; the same after a holder leaves the team; the admin can still edit it.
  - editing keeps existing courses the lead could not newly add; deleting needs `confirm: true` (400), removes the bundle and its holdings, and is audited; progress tables are untouched.
- [ ] **Step 2:** run — FAIL. **Step 3:** implement. **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** `git commit -m "M4: bundles that admins and leads create, assign and apply to a team (FR-ASN-02)"`

---

### Task 3: Access and due dates for learners (FR-ASN-01, FR-ASN-02, L6, L8, L9)

**Files:** Modify `server/services/learning.js`; create `tests/assigned-access.test.js`; update `tests/learn.test.js` shapes.

**Interfaces produced:** every course object from `/api/learn` gains `dueDate: 'YYYY-MM-DD' | null` and `overdue: boolean`.

- [ ] **Step 1: Failing tests.** In `tests/assigned-access.test.js`, using a person who is on no team and a published course with a course SOP and a lesson with a ready video (copy the helpers `publish`, `video`, `material` from `tests/learn.test.js`):
  - with no assignment every learner endpoint for that course answers 404 (courses list empty; course, lesson, transcript, playback, download) and so do `POST /api/progress/lessons/:id/watched` and `/materials/:id/read`;
  - after a direct assignment (insert, or through the API) all of them work;
  - after removal all answer 404 again on the next request, and the `video_progress`, `material_reads` and `lesson_progress` rows are still there; assigning again shows the same progress;
  - the same through a bundle; a course added to the bundle later is open to the holder without any other change; removing it from the bundle closes it;
  - assignment never opens drafts, unpublished courses or archived courses, and never the management endpoints (`/api/courses/:id` stays 403 for a learner);
  - due date: direct `2027-03-01` and bundle `2027-01-10` gives `2027-01-10`; none gives null; a team member with no assignment has null;
  - overdue: due yesterday (UTC) and not complete is true; due today false; complete (all required lessons) false; the same value on the courses, course and lesson responses.
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3:** In `server/services/learning.js`:

```js
const OPEN_COURSE = `c.status = 'active'
  AND EXISTS (SELECT 1 FROM ${PUBLISHED_LESSONS} WHERE pl.course_id = c.id)
  AND (? = 1
    OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = c.team_id AND tm.user_id = ?)
    OR EXISTS (SELECT 1 FROM assignments a WHERE a.course_id = c.id AND a.user_id = ? AND a.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM user_bundles ub JOIN bundle_courses bc ON bc.bundle_id = ub.bundle_id
               WHERE bc.course_id = c.id AND ub.user_id = ? AND ub.revoked_at IS NULL))`;
const who = (user) => [user.role === 'admin' ? 1 : 0, user.id, user.id, user.id];

/** The earliest due date of each assigned course, from any route (spec section 10). */
async function dueDates(db, userId) {
  const rows = await db.query(
    `SELECT course_id, DATE_FORMAT(MIN(due_date), '%Y-%m-%d') AS due FROM (
       SELECT course_id, due_date FROM assignments WHERE user_id = ? AND revoked_at IS NULL
       UNION ALL
       SELECT bc.course_id, ub.due_date FROM user_bundles ub JOIN bundle_courses bc ON bc.bundle_id = ub.bundle_id
       WHERE ub.user_id = ? AND ub.revoked_at IS NULL
     ) held GROUP BY course_id`, [userId, userId]);
  return new Map(rows.map((r) => [r.course_id, r.due]));
}

/** Overdue from the day after the due date (UTC) while a required lesson is not complete (L6). */
const withDue = (course, progress, due) => {
  const dueDate = due.get(course.id) ?? null;
  const today = new Date().toISOString().slice(0, 10);
  return { ...course, progress, dueDate, overdue: Boolean(dueDate) && dueDate < today && progress.completed < progress.total };
};
```

Use `withDue(course, progress, await dueDates(db, user.id))` wherever a course object is returned. Update the comment on the access rule (it is no longer only decision S5).

- [ ] **Step 4:** `npm test` — PASS (update `tests/learn.test.js` for the two new keys; keep its leak assertions).
- [ ] **Step 5:** `git commit -m "M4: assigned people can open the training and see when it is due (FR-ASN-01, FR-ASN-02)"`

---

### Task 4: Training chosen at invite (FR-ADM-02)

**Files:** Modify `server/routes/users.js`; test `tests/users.test.js` (append).

**Interfaces produced:** `POST /api/users` also accepts `courseIds: number[]`, `bundleIds: number[]`, `dueDate`.

- [ ] **Step 1: Failing tests:** an invite with a course and a bundle creates the holdings (`by_admin = 1`, the due date) in the same step and audits each as `assignment.set`; the person, after accepting (follow the existing invite test), sees those courses at `/api/learn/courses`; an unknown course, an archived course, an unknown bundle or a bad date answers 400 and creates **no** user, email or holding; lists over 100 are refused; a team lead still gets 403.
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3:** Validate before the transaction with an admin scope (`{ userId: req.auth.user.id, isAdmin: true, teamIds: [] }`): `assignableCourse` and `visibleBundle` for each id, `parseDueDate`. Inside the existing transaction after `setTeams`, lock the chosen bundle rows (ascending id) with `FOR UPDATE`, then `setHolding` for each and one audit entry each.
- [ ] **Step 4:** `npm test` — PASS. `git commit -m "M4: training can be chosen while inviting (FR-ADM-02)"`

---

### Task 5: The Assignments screen (FR-ASN-01, FR-ASN-02)

**Files:** Create `client/src/pages/Assignments.jsx`, `client/src/components/assignments/PeopleTab.jsx`, `AssignDialog.jsx`, `BundlesTab.jsx`, `BundleDialog.jsx`, `ApplyBundleDialog.jsx`. Modify `client/src/App.jsx` (route `assignments`), `client/src/components/AppShell.jsx` (item `{ to: '/assignments', label: 'Assignments', icon: 'assignment_ind' }` in the "Leads and admins" group, after Media Hub).

Follow the patterns in `People.jsx` (tables and cards, dialogs, notices, focus), `LessonEditor.jsx` (tabs, arrow keys), `ConfirmDialog.jsx`, `Dialog.jsx`, `States.jsx`, `ui.js`.

- Page: heading "Assignments", tabs **People** and **Bundles**. Learners see `NoAccess`. Data: `GET /api/assignments/people` and `/options`; reload after every change, keeping the current content on screen while reloading.
- People tab: a labelled search box filtering by name or email; one card per person with name (or email), teams, and their training: each course and bundle with "Due 15 January 2027" or "No due date", a **Remove** button (with the title in `sr-only` text) when `canChange`, else the words "Assigned by an administrator". **Assign** opens `AssignDialog`: a radio choice Course or Bundle, a select listing the options (courses as "Title (Team)", unpublished ones marked "nothing published yet"), an optional date input labelled "Due date (optional)". Saving calls the PUT; server errors show in a `role="alert"`; on success announce "Assigned to <name>" and return focus to the Assign button.
- Remove asks with `ConfirmDialog`: "<name> will no longer see this training unless their team or another assignment gives it. Their progress is kept."
- Bundles tab: **New bundle**; one card per bundle: name, "Company-wide" or the team name, its courses (titles from options; one that is not in the options shows as "A course you cannot assign"), and when `editable`: **Edit**, **Delete** (confirm: "People who hold this bundle lose access to its courses unless something else gives it. Their progress is kept."). For every bundle: **Apply to a team** (team select from `options.teams`, optional due date; result "Assigned to 3 people. 1 already had it. 0 skipped (assigned by an administrator).").
- `BundleDialog`: name, for leads a required team select (admins also "Company-wide"), courses as a labelled checkbox list with a filter box. The team cannot be changed when editing.
- Empty states: "No people to assign yet" (a lead with no team members) and "No bundles yet".
- Dates are shown with `toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })` so a date never shifts by a day.

- [ ] Build to a scratch folder; check in a headless browser as admin and as lead (keyboard only, 360px, no console errors from this screen); commit `"M4: the Assignments screen for admins and team leads (FR-ASN-01, FR-ASN-02)"`.

---

### Task 6: Invite dialog and learner due dates (FR-ADM-02, FR-ASN-01, L6)

**Files:** Modify `client/src/pages/People.jsx`, `client/src/pages/Courses.jsx`, `client/src/pages/LearnCourse.jsx`, `client/src/pages/LearnLesson.jsx` (only if it shows a course header); create `client/src/components/DueDate.jsx`.

- Invite dialog: an optional "Training" fieldset below Teams: checkbox lists of courses and bundles from `GET /api/assignments/options`, and one optional due date that applies to all of them. If the options cannot load, the invite still works and says so.
- `DueDate({ dueDate, overdue })`: nothing when there is no date; "Due 15 January 2027"; when overdue "Overdue: was due 15 January 2027" with the warning colours from CLAUDE.md and an icon (words carry the meaning).
- Courses page: show `DueDate` on each card; order overdue first, then by due date, then the rest as the server sent them. Course page header: `DueDate` under the title.
- [ ] Build and browser check; commit `"M4: choose training at invite, and show due dates to learners (FR-ADM-02, FR-ASN-01)"`.

---

### Task 7: Handing over a team that is left without a lead (L11, L12)

**Files:** Create `server/services/handover.js`, `tests/handover.test.js`. Modify `server/routes/users.js` (PATCH, deactivate), `server/routes/teams.js` (`PUT /:id/members`), `server/handlers/sendEmail.js`, `client/src/pages/Teams.jsx`.

**Interfaces produced:** `withHandover(tx, teamIds, actorId, change) -> Promise`; email job `{ kind: 'handover', userId, teamId }`.

- [ ] **Step 1: Failing tests** `tests/handover.test.js` (use `seedWorld`, `createUser`, `addMember`, `signedIn`, `queuedEmails`):
  - each of these, done to a team's only lead, queues one `handover` email per active admin and one `team.no_lead` audit entry: deactivating the person; removing them from the team (both through `PATCH /api/users/:id` and `PUT /api/teams/:id/members`); keeping them as a member but not lead; changing their role to learner.
  - nothing is queued when another active or invited lead remains, when the person led no team, when the team had no lead before the change, or when the change is refused.
  - a lead of two teams who is deactivated: one set of emails for each team left without a lead.
  - the team's courses, bundles and the assignments that lead made are unchanged afterwards; a second lead of the team can change and remove those assignments and edit the team bundle (L12); the former lead gets 403 or 404 on all of them.
  - the email is sent only if the person is still an active admin and the team still has no lead; it names the team and links to `/teams`.
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3:** `server/services/handover.js`

```js
import { enqueue } from '../jobs.js';
import { audit } from './audit.js';

/** A team_lead who leads the team and is active, or invited and on the way (L11). */
export async function hasLead(db, teamId) {
  const [{ leads }] = await db.query(
    `SELECT COUNT(*) AS leads FROM team_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.team_id = ? AND tm.is_lead = 1 AND u.role = 'team_lead' AND u.status IN ('active', 'invited')`, [teamId]);
  return Number(leads) > 0;
}

/**
 * Runs `change` inside the caller's transaction. Every team in teamIds that had a lead before it and has none
 * after it is audited and every active admin is told. Nothing else moves: courses, bundles and assignments stay.
 */
export async function withHandover(tx, teamIds, actorId, change) {
  const led = [];
  for (const teamId of [...new Set(teamIds)]) if (await hasLead(tx, teamId)) led.push(teamId);
  const result = await change();
  for (const teamId of led) {
    if (await hasLead(tx, teamId)) continue;
    const admins = await tx.query("SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id");
    for (const admin of admins) await enqueue(tx, 'send_email', { kind: 'handover', userId: admin.id, teamId });
    await audit(tx, actorId, 'team.no_lead', 'team', teamId);
  }
  return result;
}
```

In the three routes wrap the existing statements of their transaction. For one person (`PATCH`, deactivate) `teamIds` is `SELECT team_id FROM team_members WHERE user_id = ? AND is_lead = 1`, read inside the transaction before the change; for the members route it is `[req.teamId]`.

In `sendEmail.js` handle `kind === 'handover'`: send only to a user who is an active admin, and only while `hasLead` is false for the team and the team exists. Subject "A team has no lead". Text: the team's name; "Its courses, bundles and assignments are unchanged. Appoint a new lead under Teams, Manage members:" and `${config.appUrl}/teams`.

- [ ] **Step 4:** On the Teams screen, for admins only, a team with no lead and no invited lead shows "No lead: appoint one under Manage members" in the warning colours with an icon (others keep "No lead yet").
- [ ] **Step 5:** `npm test`, build to scratch; `git commit -m "M4: admins are told when a team is left without a lead (FR-ADM-01, FR-TEAM-01)"`

---

### Task 8: Documents and whole-slice check

- [ ] **Spec** `docs/requirements.md`: section 4 row "Manage bundles and assign training" → Admin "Yes", Team lead "Members of own teams; own teams' bundles", Learner "No"; FR-ASN-01 starts "Admin or team lead assigns or removes…" and says leads are limited to their members and cannot change an admin's assignment; FR-ASN-02 adds who may apply; section 7 adds the screen `Assignments | /assignments | Lead, admin | Assign training, bundles | V1` and removes "assignments, bundles" from the People row; section 10 rows gain `by_admin` and `bundles.team_id`; section 11 access for `/api/assignments`, `/api/bundles` → "Admin; leads for their teams"; section 15 "Can team leads assign training?" → "Yes (developer decision, 7 December 2026)". List every changed sentence in the report.
- [ ] **Spec** also: a new requirement `FR-TEAM-02 | When a team is left without a lead, admins are emailed and the team shows it until a lead is appointed | Courses, bundles and assignments stay with the team | V1`.
- [ ] **README** progress rows 10 to 12 of the Mux check: record "developer reports progress works" dated 7 December 2026, without claiming a step the developer did not name.
- [ ] **Roadmap** (slice 3, L1 to L12; tasks 4.1 to 4.3 done; new migrations start at 008), **README** and **CLAUDE.md** (the access rule, who may assign, `server/services/assignments.js`).
- [ ] `npm test`; build to scratch.
- [ ] **Browser check** (throwaway database, own settings file, port 3200, removed afterwards): a lead assigns another team's published course to a member with yesterday's date; the member sees it as overdue and can open it; the lead removes it and it disappears; a bundle applied to the team reaches each member once; an admin invites a person with training. Say what was not checked.
- [ ] `git commit -m "M4: spec, roadmap and docs for assignments and bundles (FR-ASN-01, FR-ASN-02, FR-ADM-02)"`
