# SOP Lessons and On-screen Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An SOP is its own lesson that learners read inside the app, with no download, and mark as read.

**Architecture:** Each lesson gets a fixed kind (`video` or `sop`). The course-wide SOP upload is removed, so every SOP belongs to a lesson version. Learners get the file only through a reader-only address and see PDF pages drawn by pdf.js in the page; TXT and MD show as text. The completion rule is unchanged: it already counts a version's own SOPs.

**Tech Stack:** Express 5, MariaDB 10.4, React 19, Vite, Tailwind 4, Vitest and Supertest, `pdfjs-dist` 5.4.296 (already installed as part of `pdf-parse`, added as a direct dependency).

Design: `docs/plans/2026-12-08-sop-lessons-and-quizzes-design.md` (approved 8 December 2026). This plan covers its reading half; quizzes are a later plan.

## Global Constraints

- Spec `docs/requirements.md` wins; Task 6 changes it for this design.
- Learners cannot download or print an SOP from the learning pages. Leads and admins can still download from the editing screens.
- SOP files are PDF, TXT or MD, up to 20 MB. Word files are refused.
- An SOP lesson has exactly one document per version. A video lesson has no SOP document. Screenshots are allowed on both.
- "Mark as read" is available once the end of the document has been shown.
- Access is denied unless a rule allows it. Management endpoints: learners 403, anything the person may not manage 404. The learner access rule lives only in `server/services/learning.js`.
- Completed lessons stay completed. A replaced document must be read again.
- Lock order in publishing transactions: the lesson row, then the version row.
- Screens: loading, empty, error and no-access states; from 360px; WCAG 2.1 AA (a drawn page needs its text for screen readers); status in words; no inline styles; the content security policy is not loosened.
- Migrations safe to repeat; never edit 001 to 008.
- **Never open, print or copy any `.env` file.** Do not run `npm run dev:api`, `worker` or `migrate`.
- The developer's app runs on port 3300 from this folder: do not write `client/dist` (build with `npx vite build --outDir <scratch folder> --emptyOutDir`).
- Tests from PowerShell: `$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"; npm test`. Do not push. Cite requirement IDs.
- The only new dependency is `pdfjs-dist@5.4.296`. If installing it is refused, stop and tell the developer.

## Decisions

| ID | Decision | Source |
| --- | --- | --- |
| R1 | An SOP is its own lesson; a course is one ordered list of video and SOP lessons. The course-wide SOP upload goes. | Developer, 8 December |
| R2 | PDF, TXT, MD only. TXT and MD are shown as written, as plain text. | Developer (types); this plan (plain text) |
| R3 | No data conversion: on 8 December the only database held no SOPs and nothing is deployed. This replaces the design's "existing course SOPs become SOP lessons". | This plan |
| R4 | A lesson's kind is chosen when it is made. It can be changed only while the lesson has one draft version and no video or document. | This plan |
| R5 | A scanned PDF (no readable text) can be published: it can still be read on screen. A file the server could not read at all cannot. | This plan |
| R6 | Links inside a PDF are not clickable in the reader. | This plan |

---

### Task 1: Lesson kinds and their rules (R1, R2, R4, R5; FR-DOC-01, FR-PUB-02)

**Files:** Create `migrations/009_lesson_kind.sql`, `tests/lesson-kinds.test.js`. Modify `server/services/permissions.js`, `server/routes/courses.js`, `server/routes/lessons.js`, `server/routes/materials.js`, `server/routes/videos.js`, `server/services/documents.js`, `server/services/publishing.js`, `tests/helpers/content.js`.

**Interfaces produced:** `lessons.kind` (`'video' | 'sop'`); `access.lessonKind` from `contentAccess` for `lesson` and `version`; `lessonJson` and `versionDetail` carry `kind`; `createLesson(db, courseId, title, kind = 'video')` in the test helper.

- [ ] **Step 1: Migration** `migrations/009_lesson_kind.sql` (each statement on its own line; no semicolon inside the comment):

```sql
-- A lesson is a video or an SOP document, chosen when it is made. Safe to run again.
SET @m009 = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'lessons' AND column_name = 'kind') = 0, 'ALTER TABLE lessons ADD COLUMN kind ENUM(''video'', ''sop'') NOT NULL DEFAULT ''video'' AFTER course_id', 'DO 0');
PREPARE m009 FROM @m009;
EXECUTE m009;
DEALLOCATE PREPARE m009;
```

- [ ] **Step 2: Failing tests** `tests/lesson-kinds.test.js`, using `createTestApp`, `seedWorld`, `signedIn` and `lead = signedIn(w.leadA.email)`; upload files with supertest `.attach('file', Buffer.from(...), name)` as `tests/materials.test.js` does:
  - `POST /api/courses/:id/lessons` with `{ title, kind: 'sop' }` makes an SOP lesson; no `kind` makes a video lesson; `kind: 'audio'` answers 400.
  - an SOP lesson draft takes one `.pdf`, `.txt` or `.md` document; a second answers 409 `This lesson already has a document. Delete it first.`; a `.docx` answers 400 and names PDF, TXT, MD.
  - a video lesson refuses an SOP upload with 409 `SOP documents go in an SOP lesson.`; both kinds accept a screenshot.
  - `POST /api/videos` for a version of an SOP lesson answers 409 `This is an SOP lesson. Videos go in a video lesson.`, and the fake video adapter was not called.
  - publish problems: SOP lesson with no document → code `no_document`; `processing` → `document_not_ready`; `failed` → `document_failed`; `ready` or `no_text` → none besides the title rule. Video lesson without a video → `no_content` with message `Add a video.`, even if it has screenshots.
  - `PATCH /api/lessons/:id` `{ kind: 'sop' }` works on a lesson with one empty draft; answers 409 once it has a video, a document or a second version; another team's lead gets 404, a learner 403.
  - a new draft of a published SOP lesson copies the document and keeps the kind.
  - sending an SOP upload and a kind change together ends in one of the two being refused, never a video lesson holding a document (use `tests/helpers/race.js`).
- [ ] **Step 3:** run — FAIL.
- [ ] **Step 4: Implement.**
  - `permissions.js`: add `l.kind AS lesson_kind` to the `lesson` and `version` SQL; set `access.lessonKind` when present.
  - `courses.js` `POST /:id/lessons`: `const kind = req.body?.kind ?? 'video'; if (!['video', 'sop'].includes(kind)) return bad(res, 'Choose a video lesson or an SOP lesson.');` and insert it. `lessons.js` `lessonJson` returns `kind`, and its queries select it.
  - `lessons.js` `PATCH /:id`: accept `isRequired` and/or `kind` (400 if neither or invalid). For `kind`, in one transaction: lock the lesson row, then `SELECT id, status FROM lesson_versions WHERE lesson_id = ? FOR UPDATE`; refuse with 409 `The type can only be changed while the lesson is a single draft with no video or document.` unless there is exactly one version, it is a draft, and it has no row in `videos` and no `materials` row of type `sop`. Audit `lesson.update` with `{ kind }`.
  - `materials.js` `storeUpload`, inside the transaction after `owner.lock(tx)`, for `type === 'sop'`:

```js
// Read after the version lock, so a change of kind that held it is seen.
const [lesson] = await tx.query('SELECT l.kind FROM lessons l JOIN lesson_versions v ON v.lesson_id = l.id WHERE v.id = ?', [owner.id]);
if (lesson.kind !== 'sop') throw new DocumentError(409, 'SOP documents go in an SOP lesson.');
const [{ docs }] = await tx.query("SELECT COUNT(*) AS docs FROM materials WHERE lesson_version_id = ? AND type = 'sop'", [owner.id]);
if (Number(docs) > 0) throw new DocumentError(409, 'This lesson already has a document. Delete it first.');
```

  - `videos.js` `POST /`: refuse an SOP lesson with 409 before calling Mux, and check the kind again inside its transaction after the version lock.
  - `documents.js`: `ALLOWED.sop = { pdf, txt, md }`; remove `docx` from `ALLOWED` and `DETECTED`; `WORDS.sop = 'PDF, TXT or MD'`. For a `.docx` name the message is `Use a PDF, TXT or MD file. Save a Word document as PDF first.` Keep the `docx` branch of `extract` (and its tests).
  - `publishing.js` `publishProblems`:

```js
const [version] = await db.query('SELECT v.title, l.kind FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id WHERE v.id = ?', [versionId]);
const problems = [];
if (!version.title.trim()) problems.push({ code: 'title', message: 'Give the lesson a title.' });
if (version.kind === 'sop') {
  const [doc] = await db.query("SELECT status FROM materials WHERE lesson_version_id = ? AND type = 'sop' LIMIT 1", [versionId]);
  if (!doc) problems.push({ code: 'no_document', message: 'Upload the SOP document.' });
  else if (doc.status === 'processing') problems.push({ code: 'document_not_ready', message: 'Wait until the document has been checked.' });
  else if (doc.status === 'failed') problems.push({ code: 'document_failed', message: 'The document could not be read. Delete it and upload it again.' });
  return problems;
}
// video lessons: as now, with `if (!video) problems.push({ code: 'no_content', message: 'Add a video.' });`
```

    `versionDetail` returns `kind`.
- [ ] **Step 5:** Update existing tests that relied on the old rules (a lesson published with only an SOP now needs `kind: 'sop'`; `.docx` uploads are refused). Do not weaken what they check. `npm test` — all pass.
- [ ] **Step 6:** `git commit -m "SOP: lessons are video or SOP lessons, each with its own upload and publishing rules (FR-DOC-01, FR-PUB-02)"`

---

### Task 2: Remove the course-wide SOP (R1, R3; FR-PRG-02)

**Files:** Modify `server/routes/materials.js`, `server/routes/courses.js`, `server/services/publishing.js`, `server/services/learning.js`, `server/services/progress.js`, `server/services/reports.js`, tests. Delete `tests/course-sops.test.js`.

**Interfaces produced:** every SOP belongs to a lesson version. `courseContent` returns `sops: [{ versionId, storedName }]` (never null `versionId`). `learnCourse` returns no `sops`; its lessons and `learnLesson`'s carry `kind`.

- [ ] **Step 1: Failing tests** (add to `tests/lesson-kinds.test.js`): `POST /api/materials/for-course/:id` answers 404; `GET /api/courses/:id` and `GET /api/learn/courses/:id` have no `materials`/`sops`; a material row with `course_id` set and no version is not counted for completion, not listed, and not downloadable by a learner (404); `learnLesson` returns `kind` and only the version's own documents.
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3: Implement.**
  - `materials.js`: remove `courseOwner` and the `/for-course` route (keep the `owner` shape only if it still reads well; otherwise inline the version owner).
  - `courses.js` `GET /:id`: no materials. `publishing.js` `versionDetail`: no `courseMaterials`.
  - `progress.js` `courseContent`, the SOP query:

```sql
SELECT l.course_id, m.lesson_version_id, m.stored_name FROM materials m
JOIN lesson_versions v ON v.id = m.lesson_version_id
JOIN lessons l ON l.id = v.lesson_id AND l.published_version_id = v.id
WHERE m.type = 'sop' AND m.course_id IS NULL AND l.course_id IN (…)
```

    and in `judgeCourse`: `const own = sops.filter((s) => s.versionId === lesson.versionId);`
  - `learning.js`: delete `courseSops`; `publishedLessons` selects `pl.kind`; `learnLesson` returns `kind` and `sops: own.filter((m) => m.type === 'sop')`; `openMaterial`:

```sql
SELECT m.*, l.course_id AS open_course_id FROM materials m
JOIN lesson_versions v ON v.id = m.lesson_version_id
JOIN lessons l ON l.id = v.lesson_id AND l.published_version_id = v.id
JOIN courses c ON c.id = l.course_id
WHERE m.id = ? AND m.course_id IS NULL AND v.status = 'published' AND ${OPEN_COURSE}
```

  - `reports.js` `resumeFrom`: a lesson's times are its video and its own documents; drop the course-SOP rule and its comment.
- [ ] **Step 4:** Rewrite tests that used course SOPs to use SOP lessons (`createLesson(..., 'sop')` + `addSop(db, 'lesson_version_id', versionId)`), keeping what each proves (reading completes; a replaced document must be read again; cross-team downloads refused). Replace the "reading a course SOP resumes…" test with: reading an SOP lesson's document completes it and the next lesson is offered. List in the report every test removed and why.
- [ ] **Step 5:** `npm test`; `git commit -m "SOP: every SOP belongs to a lesson; the course-wide upload is gone (FR-DOC-01, FR-PRG-02)"`

---

### Task 3: The reader-only address and the reader (FR-DOC-01, R2, R6)

**Files:** Modify `server/routes/learn.js`, `server/services/materialFiles.js`, `vite.config.js`, `package.json`. Create `client/src/components/reader/SopReader.jsx`, `PdfPages.jsx`, `TextPages.jsx`, `loadPdf.js`, `tests/reader-routes.test.js`.

**Interfaces produced:**
- `GET /api/learn/materials/:id/view` — SOPs only, only with request header `X-ITH-Reader: 1`; `Content-Disposition: inline` with no file name; `Cache-Control: private, no-store`.
- `GET /api/learn/materials/:id/download` — screenshots only.
- `<SopReader src={url} mime={string} name={string} onEnd={() => void} />` — `onEnd` is called once, when the end of the document has been shown. `onEnd` is optional.

- [ ] **Step 1: Failing tests** `tests/reader-routes.test.js` (a published SOP lesson with a real file in `materialsDir`, as `tests/assigned-access.test.js` does): the member gets the bytes from `view` with the header, with `content-disposition: inline` and no `filename`; without the header 404; a person of another team 404 with the header; signed out 401; an unpublished version 404; `download` of an SOP answers 404 to every role (admins use the management route); `download` of a screenshot still works; `view` of a screenshot 404; the lead's `GET /api/materials/:id/download` still gives the SOP as an attachment.
- [ ] **Step 2:** run — FAIL.
- [ ] **Step 3: Server.** `sendMaterial(res, uploadDir, row, { reader = false } = {})`: when `reader`, `Content-Disposition: inline`. In `learn.js`:

```js
const learnerFile = (type, { reader = false } = {}) => async (req, res) => {
  // The reader asks with a header, so that opening the address in a browser tab gives nothing.
  if (reader && req.get('X-ITH-Reader') !== '1') return missing(res);
  const row = await openMaterial(db, req.auth.user, req.params.id);
  return row && row.type === type ? sendMaterial(res, config.uploadDir, row, { reader }) : missing(res);
};
router.get('/materials/:id/view', learnerFile('sop', { reader: true }));
router.get('/materials/:id/download', learnerFile('screenshot'));
```

- [ ] **Step 4: Library and its files.** `npm install pdfjs-dist@5.4.296 --save-exact`. In `vite.config.js` add a small plugin that publishes pdf.js's `cmaps`, `standard_fonts` and `wasm` folders under `/pdfjs/` (build and dev):

```js
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PDFJS = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
const FOLDERS = ['cmaps', 'standard_fonts', 'wasm'];

/** pdf.js loads fonts, character maps and decoders by address: serve them from our own site. */
function pdfjsFiles() {
  return {
    name: 'pdfjs-files',
    generateBundle() {
      for (const folder of FOLDERS) {
        for (const file of readdirSync(path.join(PDFJS, folder))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${file}`, source: readFileSync(path.join(PDFJS, folder, file)) });
        }
      }
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [, folder, file] = req.url.split('?')[0].split('/');
        if (!FOLDERS.includes(folder) || !/^[\w-][\w.-]*$/.test(file ?? '')) return next();
        const full = path.join(PDFJS, folder, file);
        return existsSync(full) ? createReadStream(full).pipe(res) : next();
      });
    },
  };
}
```

- [ ] **Step 5: `loadPdf.js`** (loaded only when a PDF is opened, so other pages stay small):

```js
/** Opens a PDF from its bytes. Everything pdf.js needs comes from our own address, with no eval and no WebAssembly. */
export async function loadPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  return pdfjs.getDocument({
    data, isEvalSupported: false, useWasm: false, enableXfa: false,
    cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
  }).promise;
}
```

- [ ] **Step 6: Components.**
  - `SopReader`: fetches `src` with `{ headers: { 'X-ITH-Reader': '1' }, credentials: 'same-origin' }`; loading and error (with "Try again", focus kept) states; 404 shows "This document is not available."; a 401 behaves as other requests do (see `client/src/api.js`). The whole reader is `print:hidden`, with a `hidden print:block` line "Printing is not available for SOPs." `mime === 'application/pdf'` uses `PdfPages`, otherwise `TextPages`.
  - `PdfPages`: one `<canvas>` per page, in the page flow (no inner vertical scroll). Set each canvas's `width`/`height` attributes from the page viewport first, so it holds its place; draw a page when it comes near the screen (`IntersectionObserver`, `rootMargin: '600px'`), once per zoom level; draw at `devicePixelRatio`, at most 2000 pixels wide. Canvases are `w-full h-auto` and `aria-hidden`; beside each, a `sr-only` heading "Page N of M" and the page's text from `page.getTextContent()`. A page that cannot be drawn says so in words. Buttons "Zoom out" and "Zoom in" step through the classes `w-full`, `w-[150%]`, `w-[200%]` inside an `overflow-x-auto` box (no inline styles). `onEnd` fires when the last page has been drawn and the marker after it is on screen. Destroy the document and observers on unmount.
  - `TextPages`: the text in `whitespace-pre-wrap break-words`; `onEnd` when the marker after it is on screen. Never `dangerouslySetInnerHTML`.
  - Show the page count in words above the document ("6 pages").
- [ ] **Step 7: Prove it under the real policy.** Build to scratch, run on port 3200 with a throwaway database, **with and without** dummy `MUX_*` values (the policy differs; use made-up values, never real ones), and open in a headless browser: a text PDF with a standard (not embedded) font, a PDF with an embedded font, an image-only PDF, a 30-page PDF and a Markdown file. Make the PDFs with a script in your scratchpad. Take screenshots and look at them. There must be no content security policy violation and no request to another address. Report what you saw. If the policy blocks something, report it; do not loosen the policy.
- [ ] **Step 8:** `npm test`; `git commit -m "SOP: learners get SOPs only through an on-screen reader (FR-DOC-01)"`

---

### Task 4: Learner pages (FR-LRN-01, FR-PRG-02)

**Files:** Modify `client/src/pages/LearnLesson.jsx`, `client/src/pages/LearnCourse.jsx`, `client/src/components/lesson/MaterialLists.jsx`. Create `client/src/components/reader/SopLesson.jsx`.

**Interfaces consumed:** Task 2's `lesson.kind`, `lessons[].kind`, `sops[]` (`{ id, originalName, mime, read }`); Task 3's `SopReader` and `view` address; `POST /api/progress/materials/:id/read`.

- [ ] Course page: no course SOP section; each lesson row says "Video" or "SOP" with an icon, beside its status.
- [ ] SOP lesson page: title, summary, then `SopReader` for the document, then "Mark as read". Until `onEnd` the button is `aria-disabled` with the text "Read to the end to mark it as read" tied to it by `aria-describedby`; pressing it then does nothing. A document already read shows "Read" at once, without waiting for the end. Keep the saving, failure and announcement behaviour of `useReadMarks` (move or reuse it; do not duplicate it). Screenshots follow. No player, transcript button or download link.
- [ ] Both kinds: once the lesson is completed, show "Next lesson: <title>" linking to the following lesson in the list, or "Back to the course" after the last one, directly under the completion message.
- [ ] Moving to another lesson resets the reader and the button (key by lesson).
- [ ] Remove `SopList` if nothing uses it after Task 5; the screenshot list stays.
- [ ] Headless browser as a learner at 360px and 1280px, keyboard only: open an SOP lesson, reach the end, mark as read, see it completed, go to the next lesson; no console errors. `git commit -m "SOP: learners read an SOP lesson on screen and mark it as read (FR-LRN-01, FR-PRG-02)"`

---

### Task 5: Lead screens (FR-DOC-01, FR-PUB-01)

**Files:** Modify `client/src/pages/CoursePage.jsx`, `client/src/pages/LessonEditor.jsx`, `client/src/components/lesson/MaterialsPanel.jsx`, `LessonPreview.jsx`, `PublishBar.jsx` (if it names video or course SOPs), `client/src/components/SopSection.jsx`, `client/src/pages/MediaHub.jsx` (if it mentions course SOPs).

**Interfaces consumed:** `kind` on lessons and versions; `PATCH /api/lessons/:id { kind }`; `POST /api/materials/for-version/:id`.

- [ ] Course page: remove the course SOP section. The "New lesson" form has a radio choice "Video lesson" (default) or "SOP lesson". Lesson rows show the kind.
- [ ] Lesson editor, SOP lesson: the Details card, then "Step 2: SOP document" (upload `.pdf,.txt,.md` to the draft; once one exists the upload form is hidden and the file shows its status, Download and, on a draft, Delete), then screenshots. No video or transcript panels, and no wording about videos in the publish panel.
- [ ] Lesson editor, video lesson: screenshots only; remove the "SOPs are uploaded once on the course page" note.
- [ ] While a lesson is a single draft with no video or document, offer "Change to SOP lesson" / "Change to video lesson"; show the server's refusal in a `role="alert"`; keep focus.
- [ ] Preview tab: an SOP lesson shows `SopReader` with `src={/api/materials/:id/download}` and no "Mark as read".
- [ ] Headless browser as a lead: create both kinds, upload a PDF, submit, publish, preview; 360px; keyboard; no console errors. `git commit -m "SOP: leads create, upload and preview SOP lessons (FR-DOC-01, FR-PUB-01)"`

---

### Task 6: Documents and whole-slice check

- [ ] **Spec** `docs/requirements.md`: FR-DOC-01 (an SOP lesson holds one PDF, TXT or MD document up to 20 MB; learners read it in the app and cannot download it; leads and admins can); FR-PUB-02 (what each kind needs); FR-PRG-02 (remove the course SOP sentence; keep "a replaced SOP must be read again"); FR-LRN-01 (the SOP reader); section 7 (learning page), section 10 (`lessons.kind`; `materials.course_id` unused) and section 11 (`/api/learn` view; no course upload). Change nothing about quizzes. List every changed sentence in the report.
- [ ] **README, CLAUDE.md, roadmap** and the design document (R3 replaces its conversion rule; reading half built, quizzes not): remove statements about course SOPs; new migrations start at 010; the reader is a discouragement, not protection.
- [ ] `npm test` three times; build to scratch and report the size of the PDF chunk and of the `pdfjs/` files.
- [ ] **Whole check** (throwaway database, port 3200, removed afterwards): a lead creates an SOP lesson and a video lesson (fake or no video where Mux is absent: say which), publishes the SOP lesson; a learner reads it, marks it as read, sees course progress and the dashboard update; the learner cannot get the file by opening either address in a tab. Say what was not checked (real phone, screen reader, other browsers).
- [ ] `git commit -m "SOP: spec, roadmap and docs for SOP lessons and the reader (FR-DOC-01, FR-LRN-01)"`
