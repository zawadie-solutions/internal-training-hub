# M4 slice 1: Learner Viewing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A learner sees only their own teams, finds their teams' published courses under "Courses", and opens a lesson with its video, screenshots and SOPs; a lead uploads each SOP once per course.

**Architecture:** `materials` gains a course owner (`course_id`) beside the existing version owner. Learners get their own read-only endpoints under `/api/learn`, backed by one service (`server/services/learning.js`) that holds the whole learner access rule. The management endpoints keep their lead/admin role gates unchanged.

**Tech Stack:** Node.js 22, Express 5, mysql2 (MariaDB 10.4 locally), React 19, React Router 7, Tailwind 4, Vitest and Supertest.

## Global Constraints

- Spec `docs/requirements.md` wins; Task 7 changes it for the developer's decisions of 4 December 2026.
- Access is denied unless a rule allows it. The server checks session, role and ownership on every request. Content a person cannot open answers **404**; signed-out visitors get **401**.
- Learners see published versions only. Responses to learners never contain stored file names, Mux asset IDs, drafts, or other teams' names or content.
- Every new content endpoint has cross-team, non-member, draft and signed-out tests.
- Video never passes through the server. Playback is signed only, after the permission check, with `Cache-Control: no-store`. Playback IDs and tokens never reach logs.
- Files are served only through authenticated routes, with `nosniff` and the sandbox policy.
- MySQL cannot roll back table changes: migrations must be safe to repeat, and migrations already applied (001 to 003) are never edited.
- Parameterised queries only. Audit uploads and deletions.
- Every screen has loading, empty, error and no-access states, works from 360px, meets WCAG 2.1 AA, and states status in words as well as colour.
- Keep file paths exactly as Git records them (`docs/` lowercase). Several files use CRLF: edit, do not rewrite, unless this plan says to create the file.
- **Never open, print or copy any `.env` file.** It holds real keys. Tests do not need it.
- Run tests from PowerShell: `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"; npm test`. Start MariaDB if needed: `C:\xampp\mysql\bin\mysqld.exe --defaults-file=C:\xampp\mysql\bin\my.ini --standalone`.
- Do not push or deploy. Cite requirement IDs in commit messages.

## Decisions

| ID | Decision | Source |
| --- | --- | --- |
| S1 | One SOP per course: uploaded on the course page, shown in every lesson of the course. | Developer, 4 December |
| S2 | Course SOPs have no draft or review step: learners see them as soon as the course has a published lesson. | Developer approved the design |
| S3 | The screens stop offering SOP upload on a lesson. Existing lesson SOPs stay visible and can be deleted from a draft. The API still accepts a lesson SOP (nothing is migrated). | This plan; tell the developer |
| S4 | A lesson can be published with a video, a lesson SOP, or a course SOP whose text was read (`ready`). Deleting a course SOP later does not unpublish lessons; the confirmation says so. | Developer approved the design |
| S5 | Team members (learners and leads) can open their team's **active** courses that have a published lesson; admins can open every such course. Assigning other courses comes later in M4. | Developer, 4 December |
| S6 | Learners get only their own teams from `GET /api/teams`. Leads and admins see all teams, unchanged. A team is locked unless the viewer is an admin or a member. | Developer, 4 December |
| S7 | "Courses" is in the sidebar for every role (spec section 7, My Courses). | This plan |
| S8 | Not in this slice: assignments, bundles, due dates, watch progress and resume, marking SOPs read, dashboard, analytics. | Developer, 4 December |

## File Structure

| File | Responsibility |
| --- | --- |
| `migrations/004_course_materials.sql` (new) | `materials.course_id`; `lesson_version_id` becomes optional |
| `server/services/materialFiles.js` (new) | `materialJson`, `sendMaterial` (the one safe download) |
| `server/services/learning.js` (new) | The learner access rule and the learner read models |
| `server/routes/learn.js` (new) | `/api/learn/*` |
| `server/services/playbackTokens.js` (new) | Signing for one version, shared by both playback routes |
| `server/routes/materials.js`, `courses.js`, `playback.js`, `teams.js` | Course SOP upload and management; course detail lists SOPs |
| `server/services/permissions.js`, `publishing.js` | Course materials in `contentAccess`; publish rule; locked rule |
| `client/src/components/SopSection.jsx` (new) | SOP list and upload, used by the course page and the lesson editor |
| `client/src/components/lesson/PlayerArea.jsx` (new) | Fetches tokens and shows the player, used by preview and learner page |
| `client/src/components/lesson/MaterialLists.jsx` (new) | Read-only SOP and screenshot lists |
| `client/src/pages/Courses.jsx`, `LearnCourse.jsx`, `LearnLesson.jsx` (new) | Learner screens |

---

### Task 1: Course SOPs on the server (FR-DOC-01, FR-DOC-03, S1)

**Files:**
- Create: `migrations/004_course_materials.sql`, `server/services/materialFiles.js`, `tests/course-sops.test.js`
- Modify: `server/services/permissions.js` (`RESOURCE_SQL.material`, `contentAccess`), `server/routes/materials.js`, `server/routes/courses.js` (`GET /:id`), `server/services/publishing.js` (import of `materialJson`)

**Interfaces:**
- Produces: `materialJson(row)` → `{ id, versionId, courseId, type, originalName, mime, size, caption, position, status, extractError }`; `sendMaterial(res, uploadDir, row)`; `POST /api/materials/for-course/:courseId` (multipart `file`) → 201 `{ material }`; `GET /api/courses/:id` → `{ course, lessons, materials }`; `contentAccess(db, user, 'material', id)` returns no `versionId` for a course material.

- [ ] **Step 1: Write the failing tests** in `tests/course-sops.test.js`

```js
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { PNG } from './helpers/files.js';

let t, w, admin, leadA, leadB, learner, courseId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM courses');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM rate_limits');
  courseId = await createCourse(t.db, w.teamA.id);
});

const send = (client, id = courseId, name = 'guide.txt', data = Buffer.from('Step one\n'), fields = {}) => {
  const req = client.agent.post(`/api/materials/for-course/${id}`).set('X-CSRF-Token', client.csrf);
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  return req.attach('file', data, { filename: name, contentType: 'application/octet-stream' });
};
const stored = async () => (await readdir(path.join(t.config.uploadDir, 'materials')).catch(() => []));

describe('migration 004 (S1)', () => {
  test('can be run again without error', async () => {
    await t.db.query("DELETE FROM schema_migrations WHERE name = '004_course_materials.sql'");
    await expect(migrate(t.db)).resolves.toEqual(['004_course_materials.sql']);
  });

  test('deleting a course removes its SOP rows', async () => {
    expect((await send(leadA)).status).toBe(201);
    await t.db.query('DELETE FROM courses WHERE id = ?', [courseId]);
    const [{ n }] = await t.db.query('SELECT COUNT(*) AS n FROM materials');
    expect(Number(n)).toBe(0);
  });
});

describe('course SOPs (FR-DOC-01, FR-DOC-03, S1)', () => {
  test('a lead uploads an SOP to a course; it is queued for reading, audited and listed on the course', async () => {
    const res = await send(leadA);
    expect(res.status).toBe(201);
    expect(res.body.material).toMatchObject({ courseId, versionId: null, type: 'sop', originalName: 'guide.txt', status: 'processing', position: 1 });
    expect(JSON.stringify(res.body)).not.toMatch(/stored|[a-f0-9]{32}/);
    const [job] = await t.db.query("SELECT payload FROM jobs WHERE type = 'extract_document'");
    expect(JSON.parse(job.payload)).toEqual({ materialId: res.body.material.id });
    const [entry] = await t.db.query("SELECT action FROM audit_log WHERE action = 'material.upload' ORDER BY id DESC LIMIT 1");
    expect(entry).toBeTruthy();
    expect((await send(admin)).body.material.position).toBe(2);
    const course = await leadA.get(`/api/courses/${courseId}`);
    expect(course.body.materials.map((m) => m.position)).toEqual([1, 2]);
  });

  test('refused for another team (404), a learner (403) and signed out (401), writing nothing', async () => {
    const before = (await stored()).length;
    expect((await send(leadB)).status).toBe(404);
    expect((await send(learner)).status).toBe(403);
    expect((await request(t.app).post(`/api/materials/for-course/${courseId}`)).status).toBe(401);
    expect((await stored()).length).toBe(before);
  });

  test('wrong type of file is refused, and a course cannot hold screenshots', async () => {
    expect((await send(leadA, courseId, 'run.exe', Buffer.from('MZ'))).status).toBe(400);
    const shot = await send(leadA, courseId, 'a.png', PNG, { type: 'screenshot', caption: 'x', piiConfirmed: 'true' });
    expect(shot.status).toBe(400);
  });

  test('download, retry and delete follow the course permission', async () => {
    const { id } = (await send(leadA)).body.material;
    expect((await leadA.get(`/api/materials/${id}/download`)).status).toBe(200);
    expect((await leadB.get(`/api/materials/${id}/download`)).status).toBe(404);
    await t.db.query("UPDATE materials SET status = 'failed' WHERE id = ?", [id]);
    expect((await leadB.post(`/api/materials/${id}/retry`)).status).toBe(404);
    expect((await leadA.post(`/api/materials/${id}/retry`)).status).toBe(200);
    expect((await leadB.delete(`/api/materials/${id}`)).status).toBe(404);
    const before = (await stored()).length;
    expect((await leadA.delete(`/api/materials/${id}`)).status).toBe(204);
    expect((await stored()).length).toBe(before - 1);
  });

  test('course SOPs are not copied into a lesson draft', async () => {
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    await send(leadA);
    await t.db.query("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [versionId]);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions`, {})).status).toBe(201);
    const [{ n }] = await t.db.query('SELECT COUNT(*) AS n FROM materials');
    expect(Number(n)).toBe(1);
  });
});
```

- [ ] **Step 2: Run to see it fail**

`npx vitest run tests/course-sops.test.js` — expected: failures (no migration 004, 404 on `/for-course`).

- [ ] **Step 3: The migration** `migrations/004_course_materials.sql`

```sql
-- A material belongs to a lesson version (screenshots, older SOPs) or to a course (one SOP for all its lessons).
-- The application enforces "exactly one owner": MySQL does not allow a CHECK on these foreign key columns.
-- One guarded ALTER: it applies as a whole or not at all, and running the file again does nothing.
SET @m004 = IF(
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'materials' AND column_name = 'course_id') = 0,
  'ALTER TABLE materials MODIFY lesson_version_id BIGINT UNSIGNED NULL, ADD COLUMN course_id BIGINT UNSIGNED NULL AFTER lesson_version_id, ADD KEY materials_course (course_id, position), ADD CONSTRAINT materials_course_fk FOREIGN KEY (course_id) REFERENCES courses (id) ON DELETE CASCADE',
  'DO 0');
PREPARE m004 FROM @m004;
EXECUTE m004;
DEALLOCATE PREPARE m004;
```

`server/migrate.js` runs every statement on one connection, so the variable and the prepared statement carry over.

- [ ] **Step 4: Shared file helpers** `server/services/materialFiles.js`

Move `materialJson` here (adding `courseId`) and the body of the download route.

```js
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { resolveStoredPath } from '../storage.js';

export const materialJson = (row) => ({
  id: row.id, versionId: row.lesson_version_id ?? null, courseId: row.course_id ?? null, type: row.type, originalName: row.original_name,
  mime: row.mime, size: row.size, caption: row.caption, position: row.position, status: row.status, extractError: row.extract_error ?? null,
});

/** The one way a stored file leaves the server. Call only after the permission check. */
export async function sendMaterial(res, uploadDir, row) {
  let filePath;
  let size;
  try {
    filePath = resolveStoredPath(uploadDir, row.stored_name);
    size = (await stat(filePath)).size;
  } catch {
    return res.status(404).json({ error: 'The file is missing.' });
  }
  const inline = row.type === 'screenshot';
  res.set({
    'Content-Type': row.mime,                                   // from our allowlist, never from the upload
    'Content-Length': String(size),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
  });
  // pipeline destroys the file stream when the client goes away, so no descriptor is left open.
  return pipeline(createReadStream(filePath), res, (err) => {
    if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[materials] download stream failed:', err.code ?? err.name);
  });
}
```

In `server/services/publishing.js` import `materialJson` from `./materialFiles.js` instead of `../routes/materials.js`.

- [ ] **Step 5: Permissions.** In `server/services/permissions.js` replace the `material` entry:

```js
  material: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, v.id AS version_id, v.status AS version_status, m.id AS material_id
             FROM materials m LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
             LEFT JOIN lessons l ON l.id = v.lesson_id JOIN courses c ON c.id = COALESCE(m.course_id, l.course_id) WHERE m.id = ?`,
```

`contentAccess` already adds `lessonId` and `versionId` only when the row has them, so a course material gets neither.

- [ ] **Step 6: Routes.** In `server/routes/materials.js`: remove the local `materialJson`, `createReadStream`, `stat`, `pipeline` and `resolveStoredPath`; import `{ materialJson, sendMaterial }` from `../services/materialFiles.js`. Replace the upload route with one handler for both owners:

```js
  /** Where an upload goes. `lock` runs first in the transaction and also serialises the position count. */
  const versionOwner = (req) => ({
    column: 'lesson_version_id', id: req.access.versionId, types: TYPES, audit: { versionId: req.access.versionId },
    lock: (tx) => lockDraftVersion(tx, req.access.versionId),
  });
  const courseOwner = (req) => ({
    column: 'course_id', id: req.access.courseId, types: ['sop'], audit: { courseId: req.access.courseId },
    lock: (tx) => tx.query('SELECT id FROM courses WHERE id = ? FOR UPDATE', [req.access.courseId]),
  });

  const storeUpload = (ownerOf) => async (req, res) => {
    const owner = ownerOf(req);
    const tmpPath = req.file?.path;
    const discard = () => (tmpPath ? unlink(tmpPath).catch(() => {}) : undefined);
    try {
      // A course takes SOPs only, so the field may be left out there.
      const type = req.body?.type ?? (owner.types.length === 1 ? owner.types[0] : undefined);
      if (!TYPES.includes(type)) return bad(res, 'Choose SOP or screenshot.');
      if (!owner.types.includes(type)) return bad(res, 'Only SOP documents can be added to a course.');
      if (!req.file) return bad(res, 'Choose a file.');
      if (req.file.size > LIMITS[type]) return res.status(413).json({ error: `That file is too big. ${type === 'sop' ? 'SOPs' : 'Screenshots'} can be up to ${LIMITS[type] / MB} MB.` });
      const caption = String(req.body?.caption ?? '').replace(/\s+/g, ' ').trim();
      if (caption.length > 300) return bad(res, 'The caption can have up to 300 characters.');
      if (type === 'screenshot') {
        if (!caption) return bad(res, 'Add a caption that says what the screenshot shows.');
        if (req.body?.piiConfirmed !== 'true') return bad(res, 'Confirm that customer and personal data is hidden in the screenshot.');
      }
      const { ext, mime } = await inspectFile(tmpPath, req.file.originalname, type);
      const originalName = safeOriginalName(req.file.originalname);

      const storedName = await saveUploadedFile(config.uploadDir, tmpPath, ext);
      let materialId;
      try {
        materialId = await db.transaction(async (tx) => {
          await owner.lock(tx);
          const [{ next }] = await tx.query(`SELECT COALESCE(MAX(position), 0) + 1 AS next FROM materials WHERE ${owner.column} = ? AND type = ?`, [owner.id, type]);
          const result = await tx.query(
            `INSERT INTO materials (${owner.column}, type, stored_name, original_name, mime, size, caption, position, status, pii_confirmed_at, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [owner.id, type, storedName, originalName, mime, req.file.size, caption, next, type === 'sop' ? 'processing' : 'ready',
              type === 'screenshot' ? new Date() : null, req.auth.user.id]);
          if (type === 'sop') await enqueue(tx, 'extract_document', { materialId: result.insertId });
          await audit(tx, req.auth.user.id, 'material.upload', 'material', result.insertId, { ...owner.audit, type, size: req.file.size });
          return result.insertId;
        });
      } catch (err) {
        await deleteStoredFile(config.uploadDir, storedName);
        throw err;
      }
      // After the commit: a failure here must never delete the committed row's file.
      return res.status(201).json({ material: materialJson(await readMaterial(db, materialId)) });
    } catch (err) {
      if (err instanceof DocumentError) return res.status(err.status).json({ error: err.publicMessage });
      throw err;
    } finally {
      await discard();                  // after a successful save the temp file is already moved; this is then a no-op
    }
  };

  // The version is checked, and only a draft accepted, BEFORE multer runs: a refused request never writes a byte.
  router.post('/for-version/:versionId', loadAccess('version', 'versionId'), (req, res, next) => (
    req.access.versionStatus === 'draft' ? next() : needsDraft(res)
  ), uploadLimit, receiveFile, storeUpload(versionOwner));
  router.post('/for-course/:courseId', loadAccess('course', 'courseId'), uploadLimit, receiveFile, storeUpload(courseOwner));
```

`owner.column` is one of two constants above, never request input.

Download becomes:

```js
  router.get('/:id/download', loadAccess('material'), async (req, res) =>
    sendMaterial(res, config.uploadDir, await readMaterial(db, req.access.materialId)));
```

In `PATCH /:id` and `DELETE /:id`, only a version material needs a draft:

```js
    if (req.access.versionId && req.access.versionStatus !== 'draft') return needsDraft(res);
```

and inside their transactions:

```js
      if (req.access.versionId) await lockDraftVersion(tx, req.access.versionId);
```

The delete audit becomes `{ versionId: row.lesson_version_id, courseId: row.course_id, type: row.type }`.

- [ ] **Step 7: Course detail.** In `server/routes/courses.js` add `import { materialJson } from '../services/materialFiles.js';` and:

```js
  router.get('/:id', loadAccess('course'), async (req, res) => {
    const materials = await db.query('SELECT * FROM materials WHERE course_id = ? ORDER BY position, id', [req.access.courseId]);
    res.json({ course: await readCourse(db, req.access.courseId), lessons: await lessonsOfCourse(db, req.access.courseId), materials: materials.map(materialJson) });
  });
```

- [ ] **Step 8: Run** `npx vitest run tests/course-sops.test.js tests/materials.test.js tests/content-migration.test.js tests/extract.test.js tests/cleanup.test.js tests/delete-version.test.js` — expected: all pass. If a test asserts the exact shape of a material, add `courseId: null` to it.

- [ ] **Step 9: Commit**

```bash
git add migrations/004_course_materials.sql server tests/course-sops.test.js
git commit -m "M4: SOPs can be uploaded once to a course (FR-DOC-01, FR-DOC-03)"
```

---

### Task 2: Publishing and preview use course SOPs (FR-PUB-02, S4)

**Files:**
- Modify: `server/services/publishing.js` (`publishProblems`, `versionDetail`)
- Test: `tests/course-sops.test.js` (append)

**Interfaces:**
- Consumes: course materials from Task 1.
- Produces: `versionDetail(...)` gains `courseMaterials: materialJson[]`; publish problem `{ code: 'no_content', message: 'Add a video, or an SOP on the course page.' }`.

- [ ] **Step 1: Failing tests** (append)

```js
describe('publishing with a course SOP (FR-PUB-02, S4)', () => {
  const problems = async (versionId, lessonId) =>
    (await leadA.get(`/api/lessons/${lessonId}/versions/${versionId}`)).body.version.problems.map((p) => p.code);

  test('a lesson without a video is publishable once the course has an SOP whose text was read', async () => {
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);
    const { id } = (await send(leadA)).body.material;
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);      // still being read
    await t.db.query("UPDATE materials SET status = 'ready' WHERE id = ?", [id]);
    expect(await problems(versionId, lessonId)).toEqual([]);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions/${versionId}/submit`, {})).status).toBe(200);
    expect((await leadA.post(`/api/lessons/${lessonId}/versions/${versionId}/publish`, {})).status).toBe(200);
  });

  test('another course\'s SOP does not count, and the version detail lists only this course\'s SOPs', async () => {
    const otherCourse = await createCourse(t.db, w.teamA.id, 'Other');
    const other = (await send(leadA, otherCourse)).body.material;
    await t.db.query("UPDATE materials SET status = 'ready' WHERE id = ?", [other.id]);
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    expect(await problems(versionId, lessonId)).toEqual(['no_content']);
    const mine = (await send(leadA)).body.material;
    const detail = (await leadA.get(`/api/lessons/${lessonId}/versions/${versionId}`)).body.version;
    expect(detail.courseMaterials.map((m) => m.id)).toEqual([mine.id]);
    expect(detail.materials).toEqual([]);
  });
});
```

- [ ] **Step 2: Run** — expected FAIL (`no_content` remains; no `courseMaterials`).

- [ ] **Step 3: Implement.** In `publishProblems` replace the SOP count and the `no_content` line:

```js
  const [{ sops }] = await db.query(
    `SELECT COUNT(*) AS sops FROM materials m
     WHERE m.type = 'sop' AND (m.lesson_version_id = ?
       OR (m.status = 'ready' AND m.course_id = (SELECT l.course_id FROM lessons l JOIN lesson_versions v ON v.lesson_id = l.id WHERE v.id = ?)))`,
    [versionId, versionId]);
  ...
  if (!video && Number(sops) === 0) problems.push({ code: 'no_content', message: 'Add a video, or an SOP on the course page.' });
```

In `versionDetail`, after `materials`:

```js
  const courseMaterials = await db.query(
    'SELECT m.* FROM materials m JOIN lessons l ON l.course_id = m.course_id WHERE l.id = ? ORDER BY m.position, m.id', [v.lesson_id]);
```

and add `courseMaterials: courseMaterials.map(materialJson),` to the returned object.

- [ ] **Step 4: Run** `npx vitest run tests/course-sops.test.js tests/versions.test.js tests/content-flow.test.js` — expected PASS (update any assertion on the old message text).

- [ ] **Step 5: Commit** `git commit -am "M4: a course SOP satisfies the publishing rule and shows in the preview (FR-PUB-02)"`

---

### Task 3: Learners see only their own teams (FR-TEAM-01, S6)

**Files:**
- Modify: `server/services/permissions.js` (`isTeamLocked`), `server/routes/teams.js` (`listTeams`, `GET /`)
- Test: `tests/teams.test.js`

**Interfaces:**
- Produces: `isTeamLocked(user, isMemberOfTeam)`; `GET /api/teams` returns, for a learner, only teams they belong to.

- [ ] **Step 1: Change the tests.** In `tests/teams.test.js`:
  - In "everyone signed in sees every team…", rename to "members see their team with its lead and member count" (assertions unchanged: all three clients are admin, lead or member).
  - The two "invited lead" tests read with `learnerClient` from teams the learner is not on: use `adminClient` there.
  - Replace the two "locked" tests with:

```js
  test('a team is locked unless you are an admin or a member of it (S6)', async () => {
    expect(find(await adminClient.get('/api/teams'), team.id)).toMatchObject({ locked: false });
    expect(find(await leadClient.get('/api/teams'), team.id)).toMatchObject({ locked: false, isMember: true });
    expect(find(await learnerClient.get('/api/teams'), team.id)).toMatchObject({ locked: false, isMember: true });
  });

  test('a learner gets only the teams they belong to; nothing about other teams is sent (S6)', async () => {
    const secret = await createTeam(t.db, 'Secret Department');
    const res = await learnerClient.get('/api/teams');
    expect(res.body.teams.map((x) => x.id)).toEqual([team.id]);
    expect(res.text).not.toContain('Secret Department');
    const outsiderClient = await signedIn(t.app, outsider.email);
    expect((await outsiderClient.get('/api/teams')).body.teams).toEqual([]);
    expect(find(await leadClient.get('/api/teams'), secret.id)).toMatchObject({ locked: true, isMember: false });
    expect(find(await adminClient.get('/api/teams'), secret.id)).toMatchObject({ locked: false });
  });
```

- [ ] **Step 2: Run** `npx vitest run tests/teams.test.js` — expected FAIL.

- [ ] **Step 3: Implement.**

```js
/** A team's training is open to admins and to the team's members (decision S5, S6). */
export const isTeamLocked = (user, isMemberOfTeam) => !(user.role === 'admin' || isMemberOfTeam);
```

In `listTeams`, compute `const isMember = members.some((m) => m.user_id === viewer.id);`, return `isMember` and `locked: isTeamLocked(viewer, isMember)`, and end with:

```js
  const all = teams.map(/* as above */);
  // A learner is told about their own teams only (developer decision, 4 December).
  return viewer.role === 'learner' ? all.filter((team) => team.isMember) : all;
```

The admin-only routes that call `listTeams` are unaffected.

- [ ] **Step 4: Run** `npx vitest run tests/teams.test.js tests/permissions.test.js tests/users.test.js` — expected PASS. Update any other test that expects a learner to see a team they are not on.

- [ ] **Step 5: Commit** `git commit -am "M4: learners see only their own teams (FR-TEAM-01)"`

---

### Task 4: Learner endpoints (FR-LRN-01, FR-PUB-01, FR-DOC-01, S5)

**Files:**
- Create: `server/services/learning.js`, `server/services/playbackTokens.js`, `server/routes/learn.js`, `tests/learn.test.js`
- Modify: `server/routes/playback.js`, `server/app.js`

**Interfaces:**
- Consumes: `materialJson`, `sendMaterial` (Task 1).
- Produces (all `requireAuth`, any role):
  - `GET /api/learn/courses` → `{ courses: [{ id, teamId, teamName, title, description, lessonCount }] }`
  - `GET /api/learn/courses/:id` → `{ course, lessons: [{ id, title, isRequired }], sops: material[] }`
  - `GET /api/learn/lessons/:id` → `{ course, lessons, lesson: { id, title, summary, video: null | { ready } }, sops, screenshots }`
  - `GET /api/learn/lessons/:id/playback` → `{ versionId, playbackId, durationSeconds, tokens }`
  - `GET /api/learn/materials/:id/download`

- [ ] **Step 1: Failing tests** `tests/learn.test.js`

```js
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { materialsDir } from '../server/storage.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadA, leadB, learner, outsider, courseId, published, draftOnly;
const q = (sql, params) => t.db.query(sql, params);
let files = 0;

async function material(owner, id, { type = 'sop', name = 'guide.txt', ext = 'txt' } = {}) {
  files += 1;
  const stored = `${files.toString(16).padStart(32, '0')}.${ext}`;
  await writeFile(path.join(await materialsDir(t.config.uploadDir), stored), 'content');
  const result = await q(
    `INSERT INTO materials (${owner}, type, stored_name, original_name, mime, size, caption, position, status)
     VALUES (?, ?, ?, ?, ?, 7, 'cap', ?, 'ready')`,
    [id, type, stored, name, ext === 'png' ? 'image/png' : 'text/plain', files]);
  return result.insertId;
}
async function publish({ lessonId, versionId }) {
  await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
  await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
}

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const other = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, other.id, false);
  [admin, leadA, leadB, learner, outsider] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner, other].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await q('DELETE FROM courses');
  courseId = await createCourse(t.db, w.teamA.id, 'Pre-Setup basics');
  published = await createLesson(t.db, courseId, 'Published lesson');
  await publish(published);
  draftOnly = await createLesson(t.db, courseId, 'Secret draft lesson');
  t.video.calls.length = 0;
});

const url = {
  courses: '/api/learn/courses',
  course: (id = courseId) => `/api/learn/courses/${id}`,
  lesson: (id = published.lessonId) => `/api/learn/lessons/${id}`,
  playback: (id = published.lessonId) => `/api/learn/lessons/${id}/playback`,
  file: (id) => `/api/learn/materials/${id}/download`,
};

describe('who can open a course (S5)', () => {
  test('a member sees the team\'s published courses with published lessons only', async () => {
    const list = await learner.get(url.courses);
    expect(list.status).toBe(200);
    expect(list.body.courses).toEqual([expect.objectContaining({ id: courseId, title: 'Pre-Setup basics', teamId: w.teamA.id, lessonCount: 1 })]);
    const course = await learner.get(url.course());
    expect(course.body.lessons).toEqual([{ id: published.lessonId, title: 'Published lesson', isRequired: true }]);
    expect(course.text).not.toContain('Secret draft');
  });

  test('the team lead and an admin can open it too; people on other teams cannot', async () => {
    for (const client of [leadA, admin]) expect((await client.get(url.course())).status).toBe(200);
    for (const client of [leadB, outsider]) {
      expect((await client.get(url.courses)).body.courses).toEqual([]);
      expect((await client.get(url.course())).status).toBe(404);
      expect((await client.get(url.lesson())).status).toBe(404);
      expect((await client.get(url.playback())).status).toBe(404);
    }
  });

  test('signed-out visitors get 401 everywhere', async () => {
    const sop = await material('course_id', courseId);
    for (const path_ of [url.courses, url.course(), url.lesson(), url.playback(), url.file(sop)]) {
      expect((await request(t.app).get(path_)).status).toBe(401);
    }
  });

  test('a course with nothing published, and an archived course, are not there', async () => {
    const empty = await createCourse(t.db, w.teamA.id, 'Nothing yet');
    await createLesson(t.db, empty);
    expect((await learner.get(url.courses)).body.courses.map((c) => c.id)).toEqual([courseId]);
    expect((await learner.get(url.course(empty))).status).toBe(404);
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseId]);
    expect((await learner.get(url.courses)).body.courses).toEqual([]);
    expect((await learner.get(url.course())).status).toBe(404);
    expect((await learner.get(url.lesson())).status).toBe(404);
  });

  test('leaving the team removes access on the next request', async () => {
    const person = await createUser(t.db);
    await addMember(t.db, w.teamA.id, person.id);
    const client = await signedIn(t.app, person.email);
    expect((await client.get(url.course())).status).toBe(200);
    await q('DELETE FROM team_members WHERE user_id = ?', [person.id]);
    expect((await client.get(url.course())).status).toBe(404);
  });

  test('ids that are not numbers are 404', async () => {
    expect((await learner.get('/api/learn/courses/abc')).status).toBe(404);
    expect((await learner.get('/api/learn/lessons/1e1')).status).toBe(404);
  });
});

describe('the lesson (FR-LRN-01, FR-PUB-01)', () => {
  test('shows the published version with its screenshots, lesson SOPs and course SOPs, never the draft', async () => {
    const courseSop = await material('course_id', courseId, { name: 'course.txt' });
    const lessonSop = await material('lesson_version_id', published.versionId, { name: 'old.txt' });
    const shot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    await q("UPDATE lesson_versions SET title = 'Unpublished rewrite' WHERE id = ?", [draft]);
    const res = await learner.get(url.lesson());
    expect(res.body.lesson).toEqual({ id: published.lessonId, title: 'Published lesson', summary: '', video: null });
    expect(res.body.sops.map((m) => m.id)).toEqual([courseSop, lessonSop]);
    expect(res.body.screenshots.map((m) => m.id)).toEqual([shot]);
    expect(res.body.lessons.map((l) => l.id)).toEqual([published.lessonId]);
    expect(res.text).not.toMatch(/Unpublished rewrite|Secret draft|stored|[a-f0-9]{32}/);
    expect((await learner.get(url.lesson(draftOnly.lessonId))).status).toBe(404);
  });

  test('downloads: published and course files only, and only for people who can open the course', async () => {
    const courseSop = await material('course_id', courseId);
    const publishedShot = await material('lesson_version_id', published.versionId, { type: 'screenshot', name: 's.png', ext: 'png' });
    const draftFile = await material('lesson_version_id', draftOnly.versionId);
    const ok = await learner.get(url.file(courseSop));
    expect(ok.status).toBe(200);
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['content-security-policy']).toContain('sandbox');
    expect(ok.headers['content-disposition']).toMatch(/^attachment/);
    expect((await learner.get(url.file(publishedShot))).status).toBe(200);
    expect((await learner.get(url.file(draftFile))).status).toBe(404);
    for (const client of [leadB, outsider]) {
      expect((await client.get(url.file(courseSop))).status).toBe(404);
      expect((await client.get(url.file(publishedShot))).status).toBe(404);
    }
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [published.versionId]);
    await q('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [published.lessonId]);
    expect((await learner.get(url.file(publishedShot))).status).toBe(404);
    expect((await learner.get(url.file(courseSop))).status).toBe(404);   // the course has nothing published now
  });

  test('the management endpoints stay closed to learners', async () => {
    const sop = await material('course_id', courseId);
    expect((await learner.get(`/api/courses/${courseId}`)).status).toBe(403);
    expect((await learner.get(`/api/materials/${sop}/download`)).status).toBe(403);
    expect((await learner.get(`/api/lessons/${published.lessonId}/playback`)).status).toBe(403);
  });
});

describe('playback (spec section 8)', () => {
  const video = (versionId, name) =>
    q("INSERT INTO videos (lesson_version_id, mux_asset_id, mux_playback_id, status, duration_seconds) VALUES (?, ?, ?, 'ready', 60)", [versionId, `as_${name}`, name]);

  test('signs the published video only, whatever the query asks for', async () => {
    await video(published.versionId, 'pb_live');
    const draft = (await leadA.post(`/api/lessons/${published.lessonId}/versions`, {})).body.version.id;
    await q("UPDATE videos SET mux_playback_id = 'pb_draft' WHERE lesson_version_id = ?", [draft]);
    expect((await learner.get(url.lesson())).body.lesson.video).toEqual({ ready: true });
    const res = await learner.get(`${url.playback()}?versionId=${draft}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ versionId: published.versionId, playbackId: 'pb_live' });
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(t.video.callsTo('signPlayback')).toHaveLength(1);
  });

  test('no video is 409, and nothing is signed', async () => {
    expect((await learner.get(url.playback())).status).toBe(409);
    expect(t.video.callsTo('signPlayback')).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/learn.test.js` — expected FAIL (404 "Not found").

- [ ] **Step 3: Shared signing** `server/services/playbackTokens.js`

```js
import { VideoServiceError } from '../video/mux.js';

/** Signs playback for one lesson version. The caller has already checked that the person may watch it. */
export async function sendPlayback(res, { db, video }, versionId) {
  const [row] = await db.query('SELECT status, mux_playback_id, duration_seconds FROM videos WHERE lesson_version_id = ?', [versionId]);
  if (!row || row.status !== 'ready' || !row.mux_playback_id) return res.status(409).json({ error: 'The video is not ready yet.' });
  const durationSeconds = row.duration_seconds === null ? 0 : Number(row.duration_seconds);
  let tokens;
  try {
    tokens = await video.signPlayback(row.mux_playback_id, durationSeconds);
  } catch {
    // Rebuilt without the original error so neither the playback ID nor a token can reach the logs.
    throw new VideoServiceError(502, 'The video service could not sign the playback. Try again shortly.');
  }
  res.set('Cache-Control', 'no-store');
  return res.json({ versionId, playbackId: row.mux_playback_id, durationSeconds, tokens });
}
```

In `server/routes/playback.js`, after choosing `version`, replace the rest of the handler with `return sendPlayback(res, { db, video }, version.id);` and remove the unused import.

- [ ] **Step 4: The access rule** `server/services/learning.js`

```js
import { materialJson } from './materialFiles.js';
import { toId } from '../validate.js';

/**
 * The learner access rule (decision S5), in one place. A course is open when it is active, has a published lesson,
 * and the person is an admin or a member of its team. Admin assignments will widen this later in M4.
 * Parameters for OPEN_COURSE: [isAdmin (1 or 0), userId].
 */
const OPEN_COURSE = `c.status = 'active'
  AND EXISTS (SELECT 1 FROM lessons pl WHERE pl.course_id = c.id AND pl.published_version_id IS NOT NULL)
  AND (? = 1 OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = c.team_id AND tm.user_id = ?))`;
const who = (user) => [user.role === 'admin' ? 1 : 0, user.id];

const COURSE_COLUMNS = `c.id, c.team_id, t.name AS team_name, c.title, c.description,
  (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id AND l.published_version_id IS NOT NULL) AS lesson_count`;
const courseJson = (row) => ({ id: row.id, teamId: row.team_id, teamName: row.team_name, title: row.title, description: row.description, lessonCount: Number(row.lesson_count) });

export async function openCourses(db, user) {
  const rows = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE ${OPEN_COURSE} ORDER BY t.name, c.title`, who(user));
  return rows.map(courseJson);
}

async function openCourse(db, user, courseId) {
  const [row] = await db.query(`SELECT ${COURSE_COLUMNS} FROM courses c JOIN teams t ON t.id = c.team_id WHERE c.id = ? AND ${OPEN_COURSE}`, [courseId, ...who(user)]);
  return row ? courseJson(row) : null;
}

const publishedLessons = async (db, courseId) => (await db.query(
  `SELECT l.id, l.is_required, v.title FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id
   WHERE l.course_id = ? AND v.status = 'published' ORDER BY l.position, l.id`, [courseId]))
  .map((row) => ({ id: row.id, title: row.title, isRequired: Boolean(row.is_required) }));

const courseSops = async (db, courseId) =>
  (await db.query("SELECT * FROM materials WHERE course_id = ? AND type = 'sop' ORDER BY position, id", [courseId])).map(materialJson);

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
     FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id JOIN courses c ON c.id = l.course_id
     WHERE l.id = ? AND v.status = 'published' AND ${OPEN_COURSE}`, [id, ...who(user)]);
  return row ?? null;
}

export async function learnLesson(db, user, rawId) {
  const row = await openLesson(db, user, rawId);
  if (!row) return null;
  const [video] = await db.query('SELECT status, mux_playback_id FROM videos WHERE lesson_version_id = ?', [row.version_id]);
  const own = (await db.query('SELECT * FROM materials WHERE lesson_version_id = ? ORDER BY position, id', [row.version_id])).map(materialJson);
  return {
    course: await openCourse(db, user, row.course_id),
    lessons: await publishedLessons(db, row.course_id),
    lesson: { id: row.lesson_id, title: row.title, summary: row.summary, video: video ? { ready: video.status === 'ready' && Boolean(video.mux_playback_id) } : null },
    sops: [...await courseSops(db, row.course_id), ...own.filter((m) => m.type === 'sop')],
    screenshots: own.filter((m) => m.type === 'screenshot'),
  };
}

/** The material row if this person may download it: a course SOP of an open course, or a file of a published version. */
export async function openMaterial(db, user, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT m.* FROM materials m
     LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
     LEFT JOIN lessons l ON l.id = v.lesson_id
     JOIN courses c ON c.id = COALESCE(m.course_id, l.course_id)
     WHERE m.id = ? AND (m.course_id IS NOT NULL OR (v.status = 'published' AND l.published_version_id = v.id)) AND ${OPEN_COURSE}`,
    [id, ...who(user)]);
  return row ?? null;
}
```

- [ ] **Step 5: Routes** `server/routes/learn.js`

```js
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { learnCourse, learnLesson, openCourses, openLesson, openMaterial } from '../services/learning.js';
import { sendMaterial } from '../services/materialFiles.js';
import { sendPlayback } from '../services/playbackTokens.js';

/** Read-only endpoints for taking training. Every role; what each person may open is decided in services/learning.js. */
export function learnRouter({ db, config, video }) {
  const router = Router();
  router.use(requireAuth);
  const missing = (res) => res.status(404).json({ error: 'Not found.' });
  const answer = (res, found) => (found ? res.json(found) : missing(res));

  router.get('/courses', async (req, res) => res.json({ courses: await openCourses(db, req.auth.user) }));
  router.get('/courses/:id', async (req, res) => answer(res, await learnCourse(db, req.auth.user, req.params.id)));
  router.get('/lessons/:id', async (req, res) => answer(res, await learnLesson(db, req.auth.user, req.params.id)));

  router.get('/lessons/:id/playback', async (req, res) => {
    const lesson = await openLesson(db, req.auth.user, req.params.id);
    if (!lesson) return missing(res);
    if (!video.available) return res.status(503).json({ error: 'Video is not set up on this server.' });
    return sendPlayback(res, { db, video }, lesson.version_id);      // always the published version
  });

  router.get('/materials/:id/download', async (req, res) => {
    const row = await openMaterial(db, req.auth.user, req.params.id);
    return row ? sendMaterial(res, config.uploadDir, row) : missing(res);
  });

  return router;
}
```

In `server/app.js`: import `learnRouter` and add `app.use('/api/learn', learnRouter({ db, config, video }));` after the materials router.

- [ ] **Step 6: Run** `npx vitest run tests/learn.test.js tests/playback.test.js tests/materials.test.js tests/csp.test.js` — expected PASS.

- [ ] **Step 7: Commit** `git add server tests/learn.test.js && git commit -m "M4: team members can open their team's published courses, lessons, files and video (FR-LRN-01, FR-PUB-01)"`

---

### Task 5: Lead screens: SOPs on the course page (FR-DOC-01, FR-DOC-03, S1, S3)

**Files:**
- Create: `client/src/components/SopSection.jsx`
- Modify: `client/src/components/lesson/MaterialsPanel.jsx`, `client/src/pages/CoursePage.jsx`, `client/src/components/lesson/LessonPreview.jsx`

**Interfaces:**
- Produces: `<SopSection sops uploadPath canDelete deleteNote onChanged />`. `uploadPath` (for example `/materials/for-course/7`) is `null` to hide the upload form.

- [ ] **Step 1: Create `SopSection.jsx`** by moving `SopStatus` and `SopSection` out of `MaterialsPanel.jsx` (fix the import paths: `../api.js`, `../usePolling.js`, `./Icon.jsx`, `./ui.js`, `./lesson/ConfirmDialog.jsx`, `./lesson/format.js`) with these changes:

```jsx
export default function SopSection({ sops: unsorted, uploadPath, canDelete, deleteNote, onChanged }) {
  const sops = [...unsorted].sort((a, b) => a.position - b.position || a.id - b.id);
  // ...state, polling, retry and remove as before
```

  - upload: `await upload(uploadPath, body);`
  - delete button condition: `canDelete` instead of `isDraft`; form condition: `uploadPath`
  - confirm dialog body: `<p>{toDelete.originalName} {deleteNote}</p>`
  - empty text: `No SOPs yet.`

- [ ] **Step 2: Lesson editor.** In `MaterialsPanel.jsx` remove the moved code and render:

```jsx
export default function MaterialsPanel({ version, onChanged, onGuard }) {
  const isDraft = version.status === 'draft';
  const lessonSops = version.materials.filter((m) => m.type === 'sop');
  return (
    <section aria-labelledby="materials-heading" className={`${card} space-y-8`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 3</span>
        <h2 id="materials-heading" className="text-lg font-bold">Screenshots</h2>
        {!isDraft && <span className="text-ink-soft">Read-only: only a draft can change.</span>}
      </div>
      <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
        SOPs are uploaded once on the course page and appear in every lesson of the course.
      </p>
      {lessonSops.length > 0 && (
        <SopSection sops={lessonSops} uploadPath={null} canDelete={isDraft} onChanged={onChanged}
          deleteNote="is removed from this draft. Other versions that use the same file keep it." />
      )}
      <ScreenshotSection version={version} isDraft={isDraft} onChanged={onChanged} onGuard={onGuard} />
    </section>
  );
}
```

Search `client/src` for text that still tells a lead to add an SOP to the lesson ("Documents and screenshots", "or an SOP") and point it to the course page.

- [ ] **Step 3: Course page.** In `CoursePage.jsx`, between the archived notice and the "Lessons" heading:

```jsx
      <section aria-label="Course SOPs" className={`${card} mb-8`}>
        <SopSection
          sops={data.materials}
          uploadPath={`/materials/for-course/${course.id}`}
          canDelete
          onChanged={load}
          deleteNote="is removed from every lesson of this course. Published lessons stay published."
        />
      </section>
```

Read `load` first: it must refresh without clearing `data` (so the page does not flash and focus is kept). Under the section heading the text must say: "Learners see these as soon as the course has a published lesson. There is no review step." Add an optional `intro` prop to `SopSection` for that sentence.

- [ ] **Step 4: Preview.** In `LessonPreview.jsx` list `[...version.courseMaterials, ...version.materials.filter((m) => m.type === 'sop')]` under SOPs, course ones first.

- [ ] **Step 5: Build** `npm run build` — expected: succeeds.

- [ ] **Step 6: Commit** `git add client && git commit -m "M4: leads upload SOPs once on the course page (FR-DOC-01, FR-DOC-03)"`

---

### Task 6: Learner screens (FR-LRN-01, FR-TEAM-01, S7)

**Files:**
- Create: `client/src/components/lesson/PlayerArea.jsx`, `client/src/components/lesson/MaterialLists.jsx`, `client/src/pages/Courses.jsx`, `client/src/pages/LearnCourse.jsx`, `client/src/pages/LearnLesson.jsx`
- Modify: `client/src/components/lesson/LessonPreview.jsx`, `client/src/App.jsx`, `client/src/components/AppShell.jsx`, `client/src/pages/Teams.jsx`, `client/src/pages/Home.jsx`

**Interfaces:**
- Consumes: `/api/learn/*` (Task 4).
- Produces routes: `/courses` (optional `?team=<id>`), `/courses/:courseId`, `/lessons/:lessonId`.

- [ ] **Step 1: `PlayerArea.jsx`.** Move `PlayerArea`, `MAX_REFRESHES`, `TOKEN_ERRORS` and the lazy `LessonPlayer` out of `LessonPreview.jsx` into this file, with the signature:

```jsx
/** Asks `path` for signed tokens when it opens, and again if the player reports a token error. */
export default function PlayerArea({ path, ready, title, notReadyText }) {
```

`load` calls `api(path)`; effects depend on `[ready, load]` and `load` on `[path]`; the not-ready notice shows `notReadyText`. The caller renders nothing when there is no video. In `LessonPreview.jsx`:

```jsx
      {version.video && (
        <PlayerArea key={version.id} path={`/lessons/${lesson.id}/playback?versionId=${version.id}`} ready={version.video.status === 'ready'}
          title={version.title} notReadyText="It is still being processed, or it failed. The Edit tab shows the status." />
      )}
```

- [ ] **Step 2: `MaterialLists.jsx`** — move the two lists out of `LessonPreview.jsx` so both screens use them:

```jsx
import Icon from '../Icon.jsx';
import { card, smallButton } from '../ui.js';

export function SopList({ sops, href, id = 'lesson-sops' }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">SOPs</h2>
      {sops.length === 0 ? (
        <p className="text-ink-soft">This lesson has no SOPs.</p>
      ) : (
        <ul className="space-y-2">
          {sops.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-surface-low p-3">
              <span className="flex min-w-0 items-center gap-2 font-semibold"><Icon name="description" className="shrink-0 text-primary" /><span className="min-w-0 break-all">{m.originalName}</span></span>
              <a href={href(m.id)} className={smallButton}>
                <Icon name="download" className="!text-base" />Download<span className="sr-only">: {m.originalName}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ScreenshotList({ shots, href, id = 'lesson-shots' }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">Screenshots</h2>
      {shots.length === 0 ? (
        <p className="text-ink-soft">This lesson has no screenshots.</p>
      ) : (
        <ol className="space-y-5">
          {shots.map((m) => (
            <li key={m.id}>
              <figure>
                <img src={href(m.id)} alt={m.caption} loading="lazy" className="max-h-[32rem] w-full rounded-sm border border-line bg-surface-low object-contain" />
                <figcaption className="mt-2 break-words font-semibold">{m.caption}</figcaption>
              </figure>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
```

Preview passes `href={(id) => `/api/materials/${id}/download`}`; the learner page passes `href={(id) => `/api/learn/materials/${id}/download`}`.

- [ ] **Step 3: `Courses.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading } from '../components/States.jsx';
import { card } from '../components/ui.js';

export default function Courses() {
  const [params] = useSearchParams();
  const team = Number(params.get('team')) || null;
  const [courses, setCourses] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try { setCourses((await api('/learn/courses')).courses); } catch (err) { setError(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = courses && team ? courses.filter((c) => c.teamId === team) : courses;
  let body;
  if (error) body = <ErrorState message={error} onRetry={() => { setCourses(null); load(); }} />;
  else if (!shown) body = <Loading label="Loading courses…" />;
  else if (shown.length === 0) {
    body = <EmptyState title="No courses yet" text="Courses appear here when your team publishes training." action={team ? <Link to="/courses" className="font-semibold text-primary underline">Show all courses</Link> : undefined} />;
  } else {
    body = (
      <ul className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {shown.map((c) => (
          <li key={c.id} className={`${card} flex flex-col`}>
            <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{c.teamName}</p>
            <h2 className="mt-1 break-words text-xl font-bold">{c.title}</h2>
            {c.description && <p className="mt-2 break-words text-ink-soft">{c.description}</p>}
            <p className="mt-3 text-sm text-ink-soft">{c.lessonCount} {c.lessonCount === 1 ? 'lesson' : 'lessons'}</p>
            <Link to={`/courses/${c.id}`} className="mt-4 inline-flex items-center gap-2 self-start rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white hover:bg-primary">
              <Icon name="play_arrow" />Open course<span className="sr-only">: {c.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight">Courses</h1>
      <p className="mb-6 mt-1 text-ink-soft">
        {team ? <>Showing one team. <Link to="/courses" className="font-semibold text-primary underline">Show all courses</Link></> : 'Training published for your teams.'}
      </p>
      {body}
    </>
  );
}
```

- [ ] **Step 4: `LearnCourse.jsx`**

```jsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import { SopList } from '../components/lesson/MaterialLists.jsx';
import { card } from '../components/ui.js';

const fileHref = (id) => `/api/learn/materials/${id}/download`;

export default function LearnCourse() {
  const { courseId } = useParams();
  const [state, setState] = useState({ phase: 'loading' });
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState({ phase: 'loading' });
    try {
      const data = await api(`/learn/courses/${courseId}`);
      if (mine === seq.current) setState({ phase: 'ok', data });
    } catch (err) {
      if (mine !== seq.current) return;
      setState(err instanceof ApiError && err.status === 404 ? { phase: 'denied' } : { phase: 'error', message: err.message });
    }
  }, [courseId]);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  if (state.phase === 'loading') return <Loading label="Loading course…" />;
  if (state.phase === 'denied') return <NoAccess />;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={load} />;
  const { course, lessons, sops } = state.data;
  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-sm text-ink-soft">
        <Link to="/courses" className="font-semibold text-primary underline-offset-2 hover:underline">Courses</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">{course.title}</span>
      </nav>
      <header>
        <h1 className="break-words text-3xl font-bold tracking-tight">{course.title}</h1>
        <p className="mt-1 text-ink-soft">Team: <span className="font-semibold text-ink">{course.teamName}</span></p>
        {course.description && <p className="mt-2 max-w-2xl break-words text-ink-soft">{course.description}</p>}
      </header>
      <section aria-labelledby="course-lessons" className={card}>
        <h2 id="course-lessons" className="mb-3 text-lg font-bold">Lessons</h2>
        <ol className="space-y-2">
          {lessons.map((lesson, i) => (
            <li key={lesson.id}>
              <Link to={`/lessons/${lesson.id}`} className="flex flex-wrap items-center gap-3 rounded-sm border border-line bg-surface-low p-3 hover:bg-surface-high">
                <span className="font-bold text-ink-soft">{i + 1}.</span>
                <span className="min-w-0 flex-1 break-words font-semibold">{lesson.title}</span>
                <span className="text-xs text-ink-soft">{lesson.isRequired ? 'Required' : 'Optional'}</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
      <SopList sops={sops} href={fileHref} />
    </div>
  );
}
```

A course always has a published lesson here (otherwise the server answers 404), so there is no empty lesson list.

- [ ] **Step 5: `LearnLesson.jsx`** — same loading pattern as `LearnCourse` (path `/learn/lessons/${lessonId}`, label "Loading lesson…"), then:

```jsx
  const { course, lessons, lesson, sops, screenshots } = state.data;
  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-ink-soft">
        <Link to="/courses" className="font-semibold text-primary underline-offset-2 hover:underline">Courses</Link>
        <Icon name="chevron_right" className="!text-base" />
        <Link to={`/courses/${course.id}`} className="font-semibold text-primary underline-offset-2 hover:underline">{course.title}</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">{lesson.title}</span>
      </nav>
      <h1 ref={heading} tabIndex={-1} className="break-words text-3xl font-bold tracking-tight focus:outline-none">{lesson.title}</h1>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-6">
          {lesson.video && (
            <PlayerArea key={lesson.id} path={`/learn/lessons/${lesson.id}/playback`} ready={lesson.video.ready} title={lesson.title}
              notReadyText="This video is not available yet. Tell your team lead if it stays like this." />
          )}
          {lesson.summary && <p className={`${card} whitespace-pre-line break-words`}>{lesson.summary}</p>}
          <SopList sops={sops} href={fileHref} />
          <ScreenshotList shots={screenshots} href={fileHref} />
        </div>
        <nav aria-labelledby="lesson-list" className={`${card} self-start`}>
          <h2 id="lesson-list" className="mb-3 text-lg font-bold">Lessons</h2>
          <ol className="space-y-1">
            {lessons.map((l, i) => (
              <li key={l.id}>
                <Link to={`/lessons/${l.id}`} aria-current={l.id === lesson.id ? 'page' : undefined}
                  className={`block break-words rounded-sm border-l-4 px-3 py-2 ${l.id === lesson.id ? 'border-primary bg-surface-high font-bold' : 'border-transparent hover:bg-surface-low'}`}>
                  {i + 1}. {l.title}{l.id === lesson.id && <span className="block text-xs text-ink-soft">You are here</span>}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      </div>
    </div>
  );
```

with these two refs and effect, so choosing another lesson from the list moves focus to its heading while the first page load does not:

```jsx
  const heading = useRef(null);
  const shownBefore = useRef(false);
  useEffect(() => {
    if (state.phase !== 'ok') return;
    if (shownBefore.current) heading.current?.focus();
    shownBefore.current = true;
  }, [state]);
```

- [ ] **Step 6: Wire up.**
  - `App.jsx`: routes `courses` → `Courses`, `courses/:courseId` → `LearnCourse`, `lessons/:lessonId` → `LearnLesson`.
  - `AppShell.jsx`: in the "Learn" group, between Dashboard and Teams: `{ to: '/courses', label: 'Courses', icon: 'school' }`. Check that the self-hosted icon font renders `school`.
  - `Teams.jsx` `TeamCard`: when `!team.locked`, add `<Link to={`/courses?team=${team.id}`}>Access Learning Portal<span className="sr-only">: {team.name}</span></Link>` styled with `primaryButton`; change the locked sentence to "Training for this team is open to its members". Page subtitle: learners "The teams you belong to."; others unchanged. Learner empty state: title "You are not on a team yet", text "An administrator adds you to your team."
  - `Home.jsx`: the empty state text becomes "Find your team's training under Courses." with a link action to `/courses`.

- [ ] **Step 7: Build** `npm run build`.

- [ ] **Step 8: Commit** `git add client && git commit -m "M4: Courses menu, course and lesson pages for learners (FR-LRN-01, FR-TEAM-01)"`

---

### Task 7: Documents and whole-slice check

**Files:** `docs/requirements.md`, `docs/plans/2026-12-01-v1-roadmap.md`, `README.md`, `CLAUDE.md`

- [ ] **Step 1: Specification** (developer decisions of 4 December 2026):
  - Section 2, "Lesson": "One process: a video and screenshots; SOPs belong to the course (at least a video or a course SOP)". "Material": "An SOP document attached to a course, or a screenshot attached to a lesson". "Assigned": "The learner has been given access to the course: through membership of its team, directly or through a bundle".
  - Section 4 table: "See the team directory" for Learner: "Own teams only". "Open course content" for Learner: "Own teams and assigned".
  - FR-TEAM-01: "Admins and leads browse all teams with lead and member count; learners see their own teams" / "Teams without accessible training show a locked state and no content; other teams are not sent to learners".
  - FR-DOC-01: "Lead uploads SOPs once per course (PDF, DOCX, TXT, MD; up to 20 MB)".
  - Section 7, publishing flow step 1: "Upload the course's SOPs on the course page; create a lesson and upload the video and screenshots."
  - Section 10: `materials` row: "lesson\_version\_id or course\_id". The access sentence at line "A learner can open a course when…": add "when they are a member of its team," first.
- [ ] **Step 2: Roadmap:** under M4 add "Slice 1 (learner viewing): `2026-12-04-m4-learner-viewing.md`" with decisions S1 to S8; mark task 4.6 as partly done (page without resume, mark-read and reporting); note that 4.2 must extend `server/services/learning.js`.
- [ ] **Step 3: README:** what learners can do; where SOPs are uploaded; that migration 004 runs at start.
- [ ] **Step 4: CLAUDE.md:** current state ("M4 slice 1 built on `m4-learner-view`, waiting for developer review"); architecture: `/api/learn`, `services/learning.js` holds the learner rule; domain rules: replace the learner access sentence and the team-lock sentence; content endpoints rule (learners use `/api/learn`, management endpoints stay 403).
- [ ] **Step 5: Whole suite and build:** `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"; npm test; npm run build` — expected: all pass (2 Windows-only skips).
- [ ] **Step 6: Browser check** in a headless browser against a throwaway database (create `ith_check`, a temporary settings file in the scratchpad with no Mux values, port 3200; drop both afterwards; never read the project's `.env`): lead uploads a course SOP, publishes an SOP-only lesson; learner member sees only their team, opens Courses, the course, the lesson, downloads the SOP; learner of another team sees nothing and a typed lesson address shows the no-access state; keyboard only; 360px width without horizontal scroll. Report what was and was not checked.
- [ ] **Step 7: Commit** `git add docs README.md CLAUDE.md && git commit -m "M4: spec, roadmap and docs for course SOPs and learner viewing (FR-TEAM-01, FR-DOC-01, FR-LRN-01)"`

**Developer checks after this slice:** the real Mux playback check (README checklist; with the new keys in `.env`, upload a video, run `npm run worker` until it is ready, publish, and play it as a learner).
