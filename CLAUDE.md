# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Internal Training Hub: a private web app for Zawadie Solutions where new employees learn internal processes from videos, SOPs and screenshots published by team leads.

## Current state

**Milestone: M4 Learning. Slice 1 (learner viewing) is reviewed and merged (pull request #1); the transcript button and review comments with reviewer emails (FR-PUB-04) are on `m4-learner-view`; slice 2 (progress, resume, marking SOPs read) is built on `m4-progress` (developer reports progress works), not merged; slice 3 (assignments, bundles, due dates, teams left without a lead) is on `m4-assignments`, approved by the developer on 8 December, not merged; slice 4 (dashboard, analytics, CSV, team card progress; FR-PRG-04) is on `m4-dashboard`, approved by the developer on 8 December, not merged** (plans `docs/plans/2026-12-04-m4-learner-viewing.md`, decisions S1 to S8, `docs/plans/2026-12-07-m4-progress.md`, G1 to G7, `docs/plans/2026-12-07-m4-assignments.md`, L1 to L12, and `docs/plans/2026-12-08-m4-dashboard.md`, N1 to N9). M1 to M3 are merged into `main` (M3 reviewed on 4 December; plan `docs/plans/2026-12-02-m3-content.md`; its Step 4, the real Mux check, is a checklist in `README.md`, partly done on 7 December: webhooks, interrupted uploads, plan errors and the token expiry checks are still unchecked; the developer reports that progress works, but its steps 10 to 15 have not been confirmed one by one). Slice 1 gives learners seeing only their own teams and the Courses, course and lesson pages. Nothing else is left to build in M4. **SOP lessons and the on-screen reader are built on `sop-reader`, not merged** (plan `docs/plans/2026-12-08-sop-reader.md`, decisions R1 to R6; the spec was changed for them): a lesson is a video or an SOP, an SOP is one PDF, TXT or MD document that learners read in the app and cannot download, and the course-wide SOP upload is gone. The quizzes half of the approved design (`docs/plans/2026-12-08-sop-lessons-and-quizzes-design.md`, AI-drafted lesson quizzes, moving quizzes ahead of V2) is not built and has no plan yet. New migrations start at 010.

**Deployment (developer decision, 2 December):** the app is developed and run on localhost (`npm run dev:api`, http://localhost:3000) and uploaded to Hostinger only after the whole app is complete. M1 plan task 9 (the hPanel checks: health live, cron running, uploads surviving a redeploy) is therefore postponed to that upload. Until then the Hostinger limits in the spec (120 second requests, 120 processes, cron rules, redeploy overwriting `hbuilds/`) are assumptions, not proven, so keep following them. Do not push or deploy unless the developer asks.

D1 is decided (this folder is the repository, private, remote `zawadie-solutions/internal-training-hub`); D3, D5 and D6 are settled (roadmap section 1); D2, D4 and D7 are unconfirmed.

## Documents and precedence

1. `docs/requirements.md`: the specification. It wins over everything else. If two of its sections conflict, ask the developer.
2. `docs/plans/2026-12-01-v1-roadmap.md`: milestones, tasks, requirement coverage, documentation checks, and what to drop or correct from the design.
3. `docs/plans/2026-12-01-m1-foundation.md`: test-first steps for M1. Its tasks 1 to 8 were run and corrected where they failed.
4. `docs/design/`: Google Stitch export, one folder per screen (`code.html`, `screen.png`).

The folder is `docs/` in lowercase. Windows ignores letter case in paths but the Linux host does not, so keep every path exactly as Git records it, and rename with `git mv` through a temporary name (as M1 task 8 did).

## Working rules (spec sections 1 and 14)

- Propose a plan for the current milestone and wait for approval. Build one milestone at a time; the next starts only after tests pass and the developer has reviewed it.
- Write each milestone's detailed plan only after the previous milestone has passed review.
- Cite requirement IDs (for example `FR-AUTH-01`) in commits and tests.
- Where a decision is open, use the default in spec section 15, keep it easy to change, and tell the developer.
- Check current official documentation before using Mux, OpenAI or Hostinger interfaces.
- Never ask for production keys in chat.
- Done means: acceptance criteria tested, permission tests for every new endpoint, and migrations, `.env.example`, `README.md` and this file updated.

## Stack rules (spec sections 3 and 12 are hard rules; stop and explain if one blocks a requirement)

- One Node.js 22 app on Hostinger Business shared hosting: Express 5, JavaScript (ES modules), React + Vite + Tailwind, MySQL/MariaDB (InnoDB, `utf8mb4`, UTC) through `mysql2` with parameterised queries. Tests use Vitest and Supertest with Mux, OpenAI and email mocked.
- No Python, PostgreSQL, MongoDB, Redis, Docker, server-side rendering, WebSockets or always-running workers.
- Requests finish within 120 seconds. Long work is a queued job, and the browser polls for status.
- Keep database pools small: the 120-process limit is shared with other sites on the plan.
- Verified choices: `@mux/ts` (not `@mux/mux-node`), `pdf-parse` 2 (`unpdf` needs Node 24), database host `127.0.0.1`.

## Commands

```powershell
$env:TEST_DB_URL = "mysql://root@127.0.0.1:3306"      # account that may create and drop databases (also in .env)
npm test                                              # all tests
npx vitest run tests/jobs.test.js -t "worker died"    # one file, one test (-t matches the test name)
npm run build                                         # React app to client/dist
npm run dev:api     # API on :3000, serves client/dist, reads .env, restarts on change
npm run dev:web     # Vite on :5173, proxies /api to :3000
npm run migrate     # also runs at app start
npm run worker      # one cron run
```

- `npm start` is for Hostinger only: it does not read `.env`, so locally use `npm run dev:api`. On Hostinger set `NODE_ENV=production` (the app refuses an https APP_URL without it).
- Local database: XAMPP's MariaDB (`C:\xampp\mysql`, 10.4) on 127.0.0.1:3306, database `ith_dev`. If it is not running, start `C:\xampp\mysql\bin\mysqld.exe --defaults-file=C:\xampp\mysql\bin\my.ini --standalone`.
- `.env` is git-ignored and holds local values only (`UPLOAD_DIR` is outside the project).
- There is no lint command.

## Architecture

- One Express app serves the JSON API under `/api` and the built React files. It applies pending migrations at start. `server/app.js` builds the app from injected dependencies so tests can use it without listening.
- One database holds the data, sessions, rate limits and the job queue. hPanel cron runs `scripts/worker.js`, which claims jobs atomically, works for at most 4 minutes, retries up to 5 times with increasing delay, recovers stale locks and exits. Cron runs in UTC and does not receive the site's environment variables, so the cron command loads an env file.
- Video never passes through the server. The browser uploads straight to Mux using a server-created direct upload; webhooks at `POST /api/webhooks/mux` (signature checked on the raw body, event IDs stored, slow work queued) update status, and a reconcile job covers missed events. Playback is signed only, with tokens issued after a permission check.
- Documents and screenshots live in `UPLOAD_DIR`, shared by app and worker, outside `hbuilds/` and `public_html/` because every push redeploys and overwrites them. They are served only through authenticated routes.
- Sessions are a random cookie value whose keyed hash is the key in the `sessions` table (8 hour idle expiry, extended on use). Signed-in changes must carry the CSRF token returned by login and `GET /api/auth/me`, and any `Origin` header must be one of `allowedOrigins`. Invite and reset tokens are keyed hashes, single use, and the emailed link keeps the token after `#`. Emails are `send_email` jobs (`server/handlers/`); with no SMTP settings, development writes them to `UPLOAD_DIR/dev-mail`. `SESSION_SECRET` is the hashing key.
- Mux and OpenAI each sit behind one module (`server/video/`, `server/ai/`). The Mux adapter (`server/video/mux.js`) is optional locally (no `MUX_TOKEN_ID`: video endpoints answer 503), required in production (all five `MUX_*`; `MUX_TEST_ASSETS=true` refused) and replaced by a fake (`tests/helpers/fakeVideo.js`) in tests. Our RS256 playback signer puts `kid` in header and payload (accepted by real Mux on 7 December).
- The Mux webhook route is mounted before the JSON parser (raw body for the signature) and stores event IDs. Documents and screenshots are in `UPLOAD_DIR/materials` under random names and are served only by `/api/materials/:id/download` (leads, admins) and, for learners, `/api/learn/materials/:id/view` (SOPs, only with the reader header `X-ITH-Reader`) and `/api/learn/materials/:id/download` (screenshots only), under the learner rule, all through `sendMaterial` (`server/services/materialFiles.js`) with `nosniff` and a sandbox policy. `scripts/worker.js` schedules `reconcile_videos` (10 minutes, only when Mux is set up) and `cleanup` (daily) itself, only if none is queued or running or created within its interval. With Mux set up the CSP follows Mux's documented policy (https://www.mux.com/docs/core/content-security-policy): `connect-src` and `form-action` get `https://*.mux.com` and `https://storage.googleapis.com`, `media-src` gets `blob: https://*.mux.com`, `img-src` gets `https://image.mux.com`, `worker-src` gets `blob:`, plus `style-src-elem 'self' 'unsafe-inline'`. `https://*.mux.com` is the only wildcard; `*.litix.io` (Mux Data, off through `disableTracking`) is not allowed and its console errors are accepted; `style-src` and `script-src` stay strict (the player still logs errors for inline style attributes and the blocked Google Cast script; see roadmap Q12, Q13).
- Taking training goes through the `/api/learn` GET endpoints (courses, course, lesson, transcript, playback, SOP `view`, screenshot `download`), open to every signed-in role; the courses, course and lesson reads also store completions the person has already earned. The person's own watched ranges and SOP read marks are written through `/api/progress`, under the same access rule. `server/services/learning.js` holds the whole learner access rule; extend it there. A material belongs to a lesson version. `materials.course_id` (migration 004) is unused: the course-wide SOP upload was removed and R3 converts nothing; a leftover course-only row would stay manageable by the course's leads (permissions.js uses `COALESCE(m.course_id, l.course_id)`) but no screen lists it.
- Reporting (FR-PRG-04) is the GET endpoints of `/api/progress`: `me` (own dashboard, every role; it stores completions already earned for the courses listed), `teams` (team card figures, every role), `overview` and `report` (admins and team leads) and `report.csv` (admins). `server/services/reports.js` builds them; apart from `me` they only read. `trainingPairs` in `server/services/learning.js` is the rule for who is expected to take a course (team members and holders; a team's lead only if assigned, except in their own list; never the deactivated): keep it in step with `OPEN_COURSE`. Screens: Dashboard (`/`, `pages/Home.jsx`), Analytics (`/progress`, `pages/Analytics.jsx`) and progress on the Teams cards. Reports are not paged and use a fixed number of queries, whatever the number of people and courses; keep it so.
- Giving training goes through `/api/assignments` and `/api/bundles` (admins and team leads; tables in migration 007). `server/services/assignments.js` holds who may assign what to whom and how a holding is set and removed; `server/services/bundles.js` holds a bundle's courses and when a lead may not change it. Training chosen at invite (`POST /api/users`) uses the same functions. Lock order for a change to training: the bundle and course rows, then user rows in ascending id (`lockBundle`, `lockCourse`, `lockPerson`).
- `server/services/handover.js`: every change that can leave a team without a lead (today `PATCH /api/users/:id`, `POST /api/users/:id/deactivate`, `PUT /api/teams/:id/members`) must go through `withHandover`, which opens the transaction and takes its lock (the `team_leads` row of `app_locks`, migration 008) before anything is read, so read what the change depends on inside it. A team that loses its last lead is audited and every active admin gets a `handover` email; courses, bundles and assignments stay (FR-TEAM-02, L11, L12). A lead is a member with `is_lead` and the role `team_lead` who is active or invited, so an invited lead counts, even after the invite has expired.
- Configuration comes only from environment variables; startup fails with a clear message if a required one is missing. `.env.example` is committed with empty secrets.

Planned layout:

```text
client/            React and Tailwind source, built to client/dist
server/            app, config, db, migrate, jobs, worker, storage
server/routes/     one file per endpoint group (spec section 11)
server/services/   permissions, auth, publishing, learning, progress, reports, assignments, bundles, handover
server/middleware/ session, CSRF, roles
server/handlers/   job handlers (send_email, fetch_transcript, extract_document, reconcile_videos, cleanup)
server/video/      Mux adapter
server/ai/         V2 only
scripts/           worker.js (cron), migrate.js
migrations/        numbered SQL, never edited after deploy
tests/             Vitest and Supertest
```

MySQL cannot roll back table changes, so write migration statements that are safe to repeat.

## Domain rules that cut across features

- Access is denied unless a rule allows it. The server checks session, role and ownership on every request (matrix in spec section 4); unassigned content returns 403 or 404. Every content endpoint needs cross-team and unassigned access tests.
- A person can open an active course that has a published lesson if they are a member of its team, an admin, or hold it: by a direct assignment or through a bundle that has the course now; anything else answers 404. Holding a course opens published content only, never management. The earliest due date from any holding applies; a course is overdue from the day after it (UTC) while a required lesson is not complete. Removing a holding, a course from a bundle or a bundle ends that access and keeps progress.
- Who may assign (FR-ASN-01, FR-ASN-02): admins, anyone not deactivated, any active course and any bundle. Team leads, only members of teams they lead (themselves included): active courses of those teams and any active course with a published lesson, company-wide bundles and those teams' bundles. A lead cannot change or remove a holding an admin made (`by_admin`, 409). Leads create, change and delete bundles of teams they lead only (a company-wide one answers 403), and not while a current holder has it from an admin or is on none of their teams (409). Applying a bundle reaches the team's current members and never changes an existing due date. Learners get 403 on these endpoints; what a lead may not see or manage answers 404.
- A lesson has a fixed `kind` (`video` or `sop`, `lessons.kind`, migration 009), chosen when it is made and changeable only while it is one draft with no video or document (R4). An SOP lesson version holds exactly one SOP document (PDF, TXT or MD, up to 20 MB; Word refused); a video lesson holds no SOP; both may hold screenshots. SOPs go through draft, review and publish with their lesson. Learners get an SOP only from `GET /api/learn/materials/:id/view`, a reader-only address that answers only requests the reader makes (not a tab opened on it) and has no download or print button; `/api/learn/materials/:id/download` serves screenshots only. PDF pages are drawn by pdf.js (`pdfjs-dist`, self-hosted under `pdfjs/`, no change to the content security policy), TXT and MD as plain text, PDF links are not clickable (R6). This is a discouragement, not protection: anything shown on screen can be copied. Leads and admins download SOPs from the editing screens (`/api/materials/:id/download`).
- Content is versioned (Draft, In review, Published, Archived). Learners see published versions only, and editing a published lesson creates a new draft. Transcripts, and in V2 AI descriptions and questions, may be corrected on a published version.
- Versions may share media: a new draft copies the video row and material rows (same Mux asset, same stored file). Delete a file or Mux asset only when no row refers to it.
- Only drafts and archived versions can be deleted (after a confirmation, `deleteVersion` in `server/services/publishing.js`): never the published version or one in review, never a lesson's only version. Media shared with another version is kept. Mux is told to delete before the row goes, so a Mux failure keeps the version.
- Management endpoints (courses, lessons, videos, materials, lead playback): answer 404 for anything the person may not manage and 403 for a role that never may (learners, who use `/api/learn`). "Own teams" for managing means teams the lead leads. That rule lives in `server/services/permissions.js`.
- Publishing needs a title and, by kind, a ready video (and a checked transcript if it has one) for a video lesson, or one document that is not `processing` or `failed` for an SOP lesson (`no_text`, a scanned PDF, may be published: R5); submit for review first. Submitting queues a `review` email to active admins and the team's leads (not the submitter); returning to draft may carry a comment (`review_notes`, cleared on the next submission, never sent to learners) (FR-PUB-04). Transcripts may be corrected on a published version. Draft-changing routes call `lockDraftVersion` (`server/services/versionLock.js`); lock order is the lesson row, then the version row.
- Completion belongs to a lesson version, and a lesson counts as complete if any version was completed. Lesson completion and course progress are computed in one function (`judgeCourse` in `server/services/progress.js`, reached through `progressFor` for many people or courses and `courseStates` for one) so every screen agrees. Complete means `WATCH_THRESHOLD_PERCENT` (90) of the video watched and the lesson's SOP read (each only if the lesson has it); a lesson with neither shows complete but is not stored; a replaced SOP must be read again. Video progress is keyed by Mux asset and read marks by stored file, so new versions keep both.
- Who sees whose progress (N1): admins everyone; a team lead everyone on the courses of teams they lead, and members of those teams on any course; learners only their own. The scope is applied in one place (`enrolments` in `server/services/reports.js`). Reports leave out courses with no required lesson and mark invited people.
- The server merges watched ranges, caps them to video length and rejects growth faster than twice real time (a 10 second margin, given once and made up by real time). The player keeps unsent seconds in `sessionStorage` and sends them again; they are dropped when the server refuses them for good (for example after the session has expired).
- Invite and reset links are secrets: store tokens only as hashes, keep links out of logs and clear job payloads after sending.
- Escape all user, document and AI text. Audit invites, role changes, deactivations, assignments, publishing and deletions.
- A role change or deactivation applies at once because the user is read on every request. Admins cannot change their own role or deactivate themselves. A team is locked unless the viewer is an admin, a member of it (`isTeamLocked`) or can open one of its courses through an assignment or bundle (`openTeamIds` in `server/services/learning.js`); `GET /api/teams` sends learners their own teams only.
- Phases: V1 is the training platform; the AI coach is V2 (hidden entirely in V1); V3 is later improvements. Do not build ahead.

## Design

- Follow the exported screens for layout and components, but never ship the exported HTML: it loads Tailwind, fonts and images from external hosts. Write React components and self-host the font and icons.
- The roadmap (section 4) lists design elements to drop because the spec does not have them. All screens share one app shell, using the grouped sidebar from the People screen.
- Colours come from the exported design file, `docs/design/internal_training_hub/DESIGN.md`, not from `docs/DESIGN.md` (the earlier Stitch input). Radii are 8px controls, 12px cards, 20px dialogs (the export's front matter disagrees with its text).
- Exception, decided by the developer: build the sign-in screens (`auth_*`) as exported, with their wording and slate colours, even where the wording differs from the spec (for example "Access is granted via team lead invitation"). Deviations, also decided by the developer: the demo controls (the "State:" switcher, "System Online • v2.4.1") are left out (P8); three hints the server does not enforce are left out ("Contains letters, numbers, and special symbols", "Differs from your previous 3 passwords", "Must be a valid @zawadie.internal corporate address"), while the live "at least 12 characters" hint stays and the server enforces that minimum; factual wording follows the spec where the export is wrong (invite link 72 hours, reset link 1 hour); grey text is darkened for contrast; controls use an 8px radius.
- Warning colour is Tailwind amber: `amber-50` background, `amber-200` border, `amber-800` text (`amber-900` for headings, `amber-600` for icons only).
- The logo is `docs/Zawadie Logo.png` (copied to `client/public/logo.png`). It is taller than wide, so keep its proportions.
- `media_hub/screen.png` is black and `admin_dashboard/` has only `code.html`.
- Every screen needs loading, empty, error and no-access states, works from 360px (sidebar collapses below 1024px), meets WCAG 2.1 AA, and states status in words as well as colour.
