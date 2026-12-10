# Internal Training Hub

Private training platform for Zawadie Solutions.

## Local setup
1. Node.js 22 and a MySQL or MariaDB server.
2. `npm install`, then copy `.env.example` to `.env`.
3. Fill in `.env`. Set `SESSION_SECRET` (at least 32 characters; make one with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`) and `BOOTSTRAP_ADMIN_EMAIL` to your address, plus the database and `UPLOAD_DIR` values. Leave `SMTP_HOST` empty locally.
4. `npm run build`, then `npm run dev:api` (it reads `.env`; `npm start` does not). Migrations run at start; on a database from an earlier version this adds, among others, `004_course_materials.sql` (an earlier design's course SOPs, now unused), `006_progress.sql` (progress), `007_assignments.sql` (assignments and bundles) `008_app_locks.sql` (used when a team's lead changes), `009_lesson_kind.sql` (video or SOP lessons), `010_quizzes.sql` and `011_quiz_draft_notice.sql` (lesson quizzes), `012_ai_cost.sql` (AI cost and budget emails), `013_knowledge_base.sql` (screenshot descriptions, full-text index on transcripts), `014_coach.sql` (coach chat, escalations, daily requests) and `015_checkpoints.sql` (video checkpoints).
5. With the app running, run `npm run worker`. The worker sends the first admin's invitation: with no SMTP settings it is saved as a text file in `UPLOAD_DIR/dev-mail`. Open the file, copy the link into the browser and choose a password. Run `npm run worker` again whenever you invite someone.

## Courses, SOPs and learners
- A lesson is either a video lesson or an SOP lesson; the lead chooses when making it (Media Hub, open the course, "New lesson"), and can change it only while the lesson is a single draft with no video or document. An SOP lesson holds one document (PDF, TXT or MD, up to 20 MB; Word files are refused) and goes through draft, review and publish like any lesson. Screenshots can be added to both kinds in the lesson editor. There is no course-wide SOP upload.
- Learners read an SOP in the app: PDF pages are drawn by pdf.js, TXT and MD are shown as plain text, links inside a PDF are not clickable, and there is no download or print button. "Mark as read" works once the end of the document has been shown. Leads and admins can still download the document from the editing screens. The reader discourages copying and does not prevent it: anything shown on screen can be copied.
- A video lesson is published with a ready video (and a checked transcript if it has one); an SOP lesson with one document the server could read (this needs `npm run worker`). Both also need an approved quiz (see "Lesson quizzes"). A scanned PDF with no text can still be published and read on screen; a document that could not be read at all cannot.
- Team members open their team's active courses that have a published lesson; admins open every such course; anyone else opens such a course once it is assigned to them (see below). Under "Courses" they find the course, its lessons and the lesson page with video or the SOP reader, and screenshots. Add people to a team on the Teams screen (admin).
- Learners see only their own teams on the Teams screen.
- Not built yet: assignment or reminder emails.

## Lesson quizzes
- Every lesson version needs an approved quiz of 3 to 20 multiple-choice questions (four options, one correct, an optional explanation) before it can be published. Versions published before quizzes existed stay published and work without one. A version that was in review before quizzes existed must be returned to draft to add a quiz.
- In the lesson editor, step "Quiz": write the questions by hand, or press "Draft quiz with AI" (10 questions for an SOP lesson, 5 for a video lesson, written from the lesson's own SOP text or ready transcript by a queued job that `npm run worker` runs). Edit, add, remove or reorder them, Save, then "Approve quiz". Any change takes the approval away, and a new draft copies the quiz unapproved. Questions change only on a draft. Submitting a version for review stops an AI draft that is still being written, and a draft whose document or transcript changed meanwhile is not stored.
- Learners see the quiz below the video or SOP once they have watched 90% or marked the SOP as read. After a submit they see their score, whether they passed (80%), and for each wrong answer their own answer and the explanation, never the right option (developer decision, 10 December). Retries are free, every attempt is kept and the best counts. A lesson with an approved quiz on its published version is complete once the watch or read condition holds and the best attempt is at least 80%; lessons completed earlier stay completed.
- A quiz and its attempts are deleted with their version (only drafts and archived versions can be deleted); completions stay.
- Leads and admins see quiz results in Analytics and the CSV (see "Dashboard and analytics").
- Endpoints: `GET`/`PUT /api/versions/:id/quiz`, `POST /api/versions/:id/quiz/approve` and `/draft` (leads and admins who manage the lesson), `GET /api/learn/lessons/:id/quiz` and `POST /api/learn/lessons/:id/quiz/attempts` (anyone who can open the lesson). The completion rule is in `server/services/progress.js` (`QUIZ_PASS_PERCENT`).

### AI quiz drafting (OpenAI)
- Off by default: with `AI_ENABLED=false` (or empty) nothing is sent to OpenAI, the "Draft quiz with AI" button is disabled and says drafting is turned off, and leads write the questions by hand. The button is also disabled, with the reason, while the SOP has no usable text (for example a scanned PDF) or the video's transcript is not ready. The company approved sending training text to OpenAI for quiz drafting on 9 December 2026; turning it on is a setting, below.
- To turn it on, set in `.env` (locally) or in hPanel: `AI_ENABLED=true` and `OPENAI_API_KEY` (a key of a company OpenAI project with a monthly spend limit; never paste it into chat or commit it). Optional: `OPENAI_MODEL` (default `gpt-6-luna`) and `OPENAI_MODEL_AUTHORING` for drafting (empty means `OPENAI_MODEL`). The app refuses to start with `AI_ENABLED=true` and no key. Restart the app and the worker after a change.
- Every request uses the Responses API with `store: false`, a strict JSON schema, no tools and no names, emails or user ids. Each attempt times out after 45 seconds and is retried once on a rate limit, server error, timeout or lost connection, within 100 seconds; the worker tries a draft up to 3 times while the service is busy. A reached spend limit stops the draft at once. The lead sees the reason in words when a draft fails.
- Material over 240,000 characters is cut and the first part is used; the quiz panel then tells the lead, in words, about how many characters were used and where the material was cut (`draft_notice`, migration 011), until the next draft starts. A person may start 20 AI drafts per UTC day (`AI_DRAFTS_PER_DAY` in `server/services/quizzes.js`; admins too). Every call is logged in the `ai_usage` table (task, model, tokens, estimated cost, time, outcome; no person).
- Cost and budget (FR-ADM-03, plan 2026-12-10 C6): each `ai_usage` row gets an estimated cost (`cost_usd`, migration 012) from `AI_PRICE_INPUT_PER_MTOK` and `AI_PRICE_OUTPUT_PER_MTOK` (US dollars per million tokens; defaults 0.10 and 0.50, the `gpt-6-luna` standard prices on https://developers.openai.com/api/docs/pricing, checked 10 December 2026; one price pair for every model, cached input counted at the full price; at most 1000 each, so a typo cannot make costs too large to record). With `AI_MONTHLY_BUDGET_USD` set (at least 0.01), the provider module (`server/ai/provider.js`, `server/ai/budget.js`) sends nothing more once the estimated spend of the UTC month reaches it: a queued AI draft fails with "The AI budget for this month is used up", and the Draft button is refused up front with the same words, without using one of the day's 20 drafts; the coach says it is unavailable and checkpoint answers wait as pending. Every active admin gets one email at 80% and one at 100% each month (`ai_budget_alerts` keeps them to once; when both are crossed at once only the 100% email goes). Raising the budget after an alert has gone out does not send that month's alert again: if spend then reaches 80% or 100% of the new budget in the same month, no second email comes. Admins see **AI usage** (`/settings/ai-usage`, `GET /api/admin/ai-usage`): this month and the 6 before it by task, with calls, failures, tokens, estimated cost and the budget used. The estimate is not OpenAI's bill: keep a spend limit on the OpenAI project as the hard stop.
- Tests never call OpenAI: they use `tests/helpers/fakeAi.js`. No real OpenAI call has been made from this app yet.
- The coach and checkpoints are described under "AI coach and checkpoints" below.

## AI coach and checkpoints
Built on 10 December 2026, ahead of milestone M5, by developer decision (spec FR-AI-01 and FR-AI-03 to FR-AI-06, plan `docs/plans/2026-12-10-coach-checkpoints-analytics.md`, decisions C1 to C8). It is hidden from learners until it is switched on, and it stays at `leads` until the evaluation below has passed.

### Settings
| Setting | Values | Meaning |
|---|---|---|
| `AI_ENABLED` | `false` (default), `true` | Nothing is sent to OpenAI unless `true`; then `OPENAI_API_KEY` is required. |
| `AI_COACH_ENABLED` | `false` (default), `leads`, `true` | `false`: no coach panel and no learner checkpoints; every `/api/coach` route and the learner checkpoint routes answer 404. `leads`: team leads and admins only, on lessons they can open (for the evaluation); learners see nothing. `true`: everyone who can open the lesson. Has no effect unless `AI_ENABLED=true` (the app logs a warning). |
| `AI_DAILY_USER_LIMIT` | whole number 1 to 10000, default 50 | Coach requests per person per UTC day, shared by questions and checkpoint answers. |
| `AI_MONTHLY_BUDGET_USD` | empty (no budget) or at least 0.01 | Stops all AI work for the rest of the UTC month once the estimated spend reaches it (see "Cost and budget" above). |
| `AI_PRICE_INPUT_PER_MTOK`, `AI_PRICE_OUTPUT_PER_MTOK` | 0 to 1000, defaults 0.10 and 0.50 | US dollars per million tokens, for the estimated cost. |

The app refuses to start with any other value. Restart the app and the worker after a change. Lead checkpoint management does not depend on `AI_COACH_ENABLED`, so leads can prepare checkpoints and screenshot descriptions while learners see nothing. Questions already sent to a lead stay answerable when the coach is switched off.

### Screenshot descriptions (knowledge base)
- In the lesson editor each screenshot has "Description for the AI coach" (up to 2,000 characters). The coach gets the caption and this description, never the image. It can be corrected on a draft, a version in review or the published version, not on an archived one. A correction on the published version also reaches newer drafts and versions in review whose copy of that screenshot still has the old text. A new draft copies it.
- The coach reads only the current lesson's published version: the transcript once it is ready, the SOP text once it was read, and the screenshots. Over 80,000 tokens (characters / 4), passages are chosen with MySQL full-text search on the question (migration 013 adds the index on transcript segments). InnoDB full-text search ignores words under 3 characters and common words such as "the" or "how", so a question made only of such words falls back to the start of the lesson. The rules are in `server/services/coachSources.js`.

### Coach panel (learning page)
- With the coach shown to the person, the lesson page has a "Lesson coach" panel: on the right of the video or reader from 1024 px wide, under the video (or under the reader in an SOP lesson) below that. Hidden completely when the coach is off for the person.
- Questions up to 1,000 characters (Ctrl+Enter sends); the panel shows how many questions are left today. Each answer lists its sources as buttons: a video time moves the player to that time, "SOP, page n" opens the reader at that page (a TXT or MD SOP opens the document), a screenshot scrolls to it. History is per lesson and visible only to its author; the last 6 messages go back to the model with each question.
- "Not covered by this lesson" answers offer "Ask your team lead". After a confirmation (which says the lead will see the learner's name and email) the question goes to the active leads of the course's team, or the active admins if there is no other lead, by email. The lead's reply appears in the panel and is emailed to the learner. A disagreement between two kinds of source in a covered answer is recorded as a conflict for the leads without asking, and the learner never sees it.
- 429 (no questions left today) and 503 (budget used up, or the AI unavailable) keep the typed question; nothing is stored.

### Questions page (leads and admins)
- "Questions" in the Leads and admins group of the sidebar (`/questions`, where the lead's email links) appears once the server allows the list, with the number of open questions. Tabs Open, Answered, Closed and All. Leads see their teams' courses only and never their own questions; admins see all.
- Reply (once, up to 2,000 characters) to an open "not covered" question; Close an open or answered one with an optional note the learner never sees. A conflict can only be closed.
- Endpoints: `GET /api/escalations` (`?status=`, `?count=1` for the open count), `POST /api/escalations/:id/reply` and `/close`.

### Checkpoints
- Questions that pause a video lesson at a time (video lessons only, at most 30 per version). A lead drafts them with the AI from the ready transcript (`draft_checkpoints` job, about one per 6 minutes; 20 drafts per person per UTC day, apart from quiz drafts) or writes them, edits them and approves them, on a draft or the published version. An edit takes the approval away and keeps the answers already given. An AI draft replaces only unapproved checkpoints the AI wrote.
- Learners see approved checkpoints of the published version only while the coach is shown to them, never the expected answer, and only their own answers. Each answer (up to 1,000 characters) uses one coach request and is assessed as correct, partial or incorrect with feedback (a hint, not the expected answer); retries are free and the best verdict counts. If the AI is busy or the budget is used up, the answer waits as pending and the worker assesses it later (`assess_checkpoint`, every 6 hours while the budget is used up); if it then cannot be assessed (AI switched off, still busy after 3 runs, or the learner can no longer open the checkpoint) it fails and the request is given back. An answer the AI was paid for but that could not be used fails at once and keeps the request. Checkpoints do not count toward completion.
- Endpoints: `/api/versions/:id/checkpoints` (leads and admins who manage the lesson), `GET /api/learn/lessons/:id/checkpoints` and `POST /api/learn/checkpoints/:id/answers`.
- Lead screen: in the lesson editor of a video lesson, the "Video checkpoints" card sits under the quiz. It lists checkpoints in time order with the expected answer (learners never see it), the source places, "Drafted by AI: check it" and the approval in words. "Add checkpoint" takes a time (m:ss, h:mm:ss with two-digit minutes and seconds after a colon, or plain seconds; 0:00 up to the video's length, as the server accepts), a question and an expected answer; each checkpoint is added, edited, approved and removed on its own and saved at once (no bulk save as for the quiz). "Draft with AI" is unavailable while a checkpoint is being edited, asks first when it would replace unapproved AI checkpoints, then the card follows the draft until it is ready or failed; the reason is shown when drafting cannot start, and a cut notice is shown as for quizzes. On the published version a note says changes reach learners at once, and saving an approved checkpoint says the approval was removed. Versions in review and archived ones are read-only. Unsaved edits are guarded like the rest of the editor, and Submit for review waits until the checkpoint being edited is saved or cancelled. If the checkpoint being edited disappears (removed elsewhere), the form closes and says the changes were not saved.
- Learner screen: a "Checkpoint questions" card under the video. Playing over the time of an approved checkpoint the learner has not answered pauses the video and opens "Question at m:ss"; seeking forward past unanswered ones opens the earliest of them (and pauses a playing video); a checkpoint at 0:00 comes up as soon as the video plays, and one at the very end when it ends. The question takes focus only when focus was on the video (or nowhere); otherwise it is announced and focus stays put. An open question with an answer being typed is not replaced when the video passes another checkpoint. A pending answer counts as answered, and opening the lesson at its resume point is not a skip. Answering is optional and does not affect completion. The result is shown in words ("Correct", "Partly correct", "Not correct") with the feedback as plain text and source buttons that move the player; "Answer again" retries and the best result is kept. A pending answer says it is waiting to be assessed and the learner can keep watching (the page checks every 20 seconds); a failed answer shows the reason in an amber alert and keeps the text to send again. The card shows how many coach requests are left today; an answer updates the coach panel's count and a coach question updates the card's (each answer uses one), and "No requests left today" when they are used. "Continue watching" returns to the video and plays again if the question had stopped it. A list of all the video's questions gives each one's state and lets the learner answer or reopen it without the player. If checkpoints cannot load the video still plays.

### Not built yet
- The 12-month retention (spec section 15) is not enforced: the daily `cleanup` job does not delete old coach messages, escalations, `coach_requests` rows or checkpoint answers. Add it before learners get the coach.
- There is no checkpoint score in reports; checkpoints are not in Analytics or the CSV.

### Evaluation before learners get the coach (spec section 9, plan C8)
Manual; no script does it. Repeat it after any change of `OPENAI_MODEL`, of the coach instructions (`server/ai/coachAnswer.js`) or of how sources are chosen (`server/services/coachSources.js`).
1. Choose the pilot team's published lessons (Pre-Setup). Check that their transcripts are corrected and every screenshot has a description.
2. Set `AI_ENABLED=true`, `AI_COACH_ENABLED=leads`, an `AI_MONTHLY_BUDGET_USD`, and restart the app and the worker.
3. The team lead writes 25 questions: 20 that the lessons answer (spread over video, SOP and screenshots; for each, the expected answer and where it is) and 5 that they do not. 25 questions fit within the default 50 requests a day.
4. Signed in as the team lead, ask each question in the coach panel of the lesson it belongs to. The last 6 messages on a lesson go back with each question and can colour the answer, so note the order in which you asked them. Do not press "Ask your team lead": it emails the other leads.
5. Score each covered question as passed only if the answer is right and at least one source button goes to a place that supports it. Score each uncovered question as passed only if the panel says "Not covered by this lesson".
6. Pass mark (spec section 9, proposed): at least 18 of the 20 covered, and all 5 uncovered. Record the date, the model, the commit and the scores in the table below.
7. Only after a pass, the developer sets `AI_COACH_ENABLED=true`. Until then it stays at `leads`.

| Date | Model | Commit | Covered correct (of 20) | Uncovered declined (of 5) | Passed? | Scored by |
|---|---|---|---|---|---|---|
| | | | | | | |

## Assignments, bundles and due dates
- "Assignments" in the sidebar (admins and team leads) has two tabs: People (give or remove a course or bundle, with an optional due date) and Bundles (make, change, delete, apply to a team). A person's card lists what was assigned to them, not what their team membership opens.
- Admins assign any active course or bundle to anyone who is not deactivated. Team leads assign to members of the teams they lead (themselves included): active courses of those teams, any active course with a published lesson, company-wide bundles and those teams' bundles. A lead cannot change or remove what an admin assigned.
- A course with nothing published can be assigned (by a lead only for their own teams); it appears under Courses once a lesson is published.
- Admins make company-wide bundles and manage all bundles. Leads make and manage bundles of the teams they lead, but cannot change or delete one while someone holds it from an admin or is no longer on their teams. A company-wide bundle may hold courses a lead cannot see; the screen gives their number, and assigning the bundle gives them too.
- Applying a bundle reaches the team's current members only, and never changes a due date someone already has. Courses added to a bundle later reach its holders.
- Admins can choose courses and bundles, with one due date, while inviting a person (People screen); they are there at the first sign-in.
- If due dates differ, the earliest applies. A course is overdue from the day after (UTC) while a required lesson is not complete. Courses and the course page show the date; Courses lists overdue ones first.
- Removing an assignment, taking a course out of a bundle or deleting a bundle ends that access at once and keeps progress. Leaving a team does not remove assigned training.

## Teams without a lead
- When a team loses its last lead (the lead is deactivated, removed from the team or stops being its lead), active admins are emailed (`npm run worker` sends it) and the Teams screen shows admins "No lead: appoint one under Manage members". Courses, bundles and assignments stay; the team's other leads, or admins, manage them.
- An invited lead counts as a lead, also after the invite has expired: no email is sent and no warning shows. Resend the invite or appoint someone else.

## Progress
- Tracked for each person: which seconds of each video they have played and where they stopped, which SOPs they marked as read, and which lessons they completed. Learners see only their own; who else sees what is under "Dashboard and analytics".
- The lesson page sends played seconds every 15 seconds and on pause, end, page hide and leaving the lesson, and the video resumes where it stopped (from the beginning if that was in the last 5 seconds). Seconds that could not be sent are kept in the browser tab (`sessionStorage`) and sent again; they are dropped when the server refuses them for good (for example after the session has expired). The lead preview records nothing.
- A lesson is complete when `WATCH_THRESHOLD_PERCENT` of its video is watched (default 90, whole number from 1 to 100), its SOP is marked as read and, if its published version has an approved quiz, the best attempt is at least 80%; each applies only when the lesson has that item. A replaced SOP must be read again. Completed lessons stay completed.
- A lesson with neither video nor SOP (its document was deleted) shows as complete, but this is not saved.
- Course progress is completed required lessons out of required lessons, the same on every screen.
- The server refuses video time added faster than twice real time (with a 10 second margin). This limits speed; it does not prove that someone watched.
- Endpoints: `POST /api/progress/lessons/:id/watched` and `POST /api/progress/materials/:id/read`. The rule is in `server/services/progress.js`.

## Dashboard and analytics
- Dashboard (`/`, everyone): the person's courses from their teams (also teams they lead) and from assignments, overdue first, then due within 7 days, in progress, not started, completed and those with no required lessons; counts of courses, completed and due this week; and a card to carry on: "Resume lesson" for the unfinished lesson watched or read last, or "Start next lesson" once that one is finished.
- Admins and team leads also see, below it: people with training, the share of courses completed and the number overdue, average progress by team, and the five most overdue. A "course" in the totals is one person on one course. A team's percentage is the average of each person's share of the required lessons of that team's courses (spec section 7).
- Analytics (`/progress`, admins and team leads): the views People (most overdue first), Courses and Teams, filtered by course team, course, status and name or email. The filters are kept in the page address. The team filter and the Teams view mean the team the course belongs to.
- Who sees whom: admins see everyone. A team lead sees everyone taking the courses of the teams they lead, and the members of those teams on any course. Learners see only their own.
- Who is counted: members of a course's team and anyone it is assigned to. A team lead is not counted on their own team's courses unless assigned. Invited people are marked "Invited"; deactivated people are left out. Only active courses with a published lesson and at least one required lesson are reported.
- "Export CSV" (admins only) gives one row per person and course, with the filters applied. A value a spreadsheet could run as a formula gets an apostrophe in front.
- Team cards: admins see each team's figure, leads see it for the teams they lead, and anyone else on a team sees their own progress on its courses. A team with nothing to count shows none.
- Endpoints: `GET /api/progress/me` and `/teams` (signed in), `/overview` and `/report` (admins and team leads) and `/report.csv` (admins). Together with the two above they share one limit of 120 requests a minute per person. The rules are in `server/services/reports.js`.
- Reports are worked out afresh on each request and are not paged.
- Quiz results (plan 2026-12-10 C7): per person and course, Analytics shows "N of M quizzes passed" and the average best score, and the person detail lists each quizzed lesson with its result in words (Passed, Not passed yet, Not tried, or Completed before the quiz), best score and attempts. Quizzes required are those of required lessons whose published version has an approved quiz, leaving out lessons completed before they had one ("never asked for a quiz", FR-PRG-02). The average is of the best scores of those tried, rounded down, and empty when none was tried. Optional lessons' quizzes are listed in the person detail but not counted. `report.csv` has the columns "Quizzes passed", "Quizzes required" and "Average quiz score" after "Due date". Same scope and the same fixed number of queries as the rest of the report. Learners see their own results on their lesson pages.

## Tests
Set `TEST_DB_URL` to an account that may create and drop databases, then `npm test`.

## Video (Mux)
Video is optional locally: Mux is keyed on `MUX_TOKEN_ID`. With it empty the app works without video (even if other `MUX_*` values are set; the app logs one warning naming them) and video endpoints answer 503 "Video is not set up on this server". Documents, screenshots and courses still work. `MUX_MAX_VIDEOS` is optional and defaults to 10.

To use video:
1. In company-owned Mux accounts create two separate environments, Development and Production.
2. In each environment create an access token (`MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`), a signing key (`MUX_SIGNING_KEY_ID`; paste the base64 private key exactly as the dashboard shows it into `MUX_SIGNING_PRIVATE_KEY`) and a webhook for `APP_URL/api/webhooks/mux`. The signing secret belongs to the endpoint (`MUX_WEBHOOK_SECRET`).
3. Locally also set `MUX_TEST_ASSETS=true` (test videos are watermarked with the Mux logo, limited to 10 seconds and deleted after 24 hours; source: the `new_asset_settings.test` field in Mux's API reference, https://www.mux.com/docs/api-reference/video/direct-uploads/create-direct-upload). Never set it in production; the app refuses it there. Never put production keys in chat.

Notes:
- A webhook cannot reach `localhost`. Either forward Mux's events with the Mux CLI (see Mux's documentation for local webhook forwarding; its secret is per environment), or wait up to 10 minutes plus the next cron run for the `reconcile_videos` job to repair the state.
- `MUX_MAX_VIDEOS` is the most videos the app keeps (default 10, `0` means no limit). The spec assumes the free plan's 10; Mux's current pricing pages show no such cap, so confirm it on the account.
- To free Mux storage, delete unused drafts and archived versions from the lesson editor (choose the version, then "Delete this draft" or "Delete this version"). A video is removed from Mux only when no other version of the lesson uses it; the published version and a lesson's only version cannot be deleted.
- Uploaded documents and screenshots live in `UPLOAD_DIR/materials` and are served only through authenticated routes.
- `npm run worker` must run (cron in production) for transcripts, document text extraction, `reconcile_videos`, the daily `cleanup`, emails, and the AI jobs (`draft_questions`, `draft_checkpoints`, `assess_checkpoint`).
- Mux Player is in maintenance mode (Mux recommends Video.js for new projects). The spec names Mux Player. React 19 is supported: the `peerDependencies` of `@mux/mux-player-react` and `@mux/mux-uploader-react` list `^19` (see their `package.json` in `node_modules`). It is used; switching later means changing one component.

### Real Mux check (needs your Development environment; partly done, see the table)
Before you start: put the Development values in the git-ignored `.env` with `MUX_TEST_ASSETS=true`, run `npm run build`, `npm run dev:api` and, in a second window, `npm run worker` every few minutes (or whenever a step says "wait"). Forward webhooks with the Mux CLI as described in the Notes above (otherwise wait for `reconcile_videos`). Sign in as an admin or team lead. The lesson editor is: Media Hub, open a course, open a lesson. Record each answer in the table at the end of this list and then in the roadmap's section 2 list of unconfirmed items.

1. In the lesson editor, Video tab, choose a short video file. Status moves Uploading, Processing, Ready. Does a test-asset direct upload work? If not, use a real short video.
2. With webhooks reaching the app (Mux CLI, step above), check that `video.upload.asset_created`, `video.asset.ready`, `video.asset.errored` (use a corrupt file) and `video.asset.track.ready` match the shapes in `tests/fixtures/mux-events.js`. Fix the fixtures and `server/services/videoEvents.js` for any difference and add a test.
3. Does the generated English caption track appear, and does the transcript download work with the signed token? Is the stored-video limit real on this account, and what error appears at the cap? To check the transcript download by hand: with the lesson open, open the browser's DevTools, Network tab, find the request to the playback endpoint (`/api/lessons/<id>/playback`) and note the playback ID; the caption track ID is in the Mux dashboard under the asset. Then `curl -i "https://stream.mux.com/<playback id>/text/<track id>.vtt?token=<token>"` must answer 200 with WebVTT text and the same address without `?token=` must answer 403. The transcript the editor shows must match.
4. Does the preview play with the tokens? With the playback ID from step 3, run `curl -i "https://stream.mux.com/<playback id>.m3u8"` (no token), then once with `?token=<expired or wrongly signed token>` (change one character of a real token for "wrongly signed"; an expired one is any token you saved more than the validity period earlier). Each must answer 403; with a fresh token from the playback endpoint it must answer 200. Confirm the playback ID is signed-only. This also proves that the custom RS256 signer in `server/video/mux.js` (token `kid` in header and payload; the SDK puts it only in the payload) is accepted by Mux. Never paste real tokens into chat.
5. Open the browser console on the editor and the preview. The policy follows Mux's documented one (https://www.mux.com/docs/core/content-security-policy: `https://*.mux.com` in `connect-src`, `media-src` and `form-action`, `https://image.mux.com` in `img-src`, `https://storage.googleapis.com` in `connect-src` and `form-action`, `worker-src blob:`, plus inline `<style>` elements). List every remaining violation (expected: Mux Data `*.litix.io`, which is switched off and deliberately not allowed, the Google Cast script, inline style attributes). Change the policy only as far as needed, keep `tests/csp.test.js` green, and allow no wildcard other than `https://*.mux.com`.
6. Start a large upload (a few hundred MB), then in the browser DevTools Network tab choose "Offline" for a minute and switch back to "No throttling". Does it resume? Then reload mid-upload: the editor shows "The upload did not finish. Choose the same file again to continue." Choose the same file: does it resume the same Mux upload (the Mux dashboard shows one upload, not two)? If not, switch the component to `@mux/upchunk`.
7. Delete a draft video: the Mux asset disappears from the dashboard. Delete a draft that shares its video with a published version: the asset stays. Delete an archived version with its own video: its asset disappears too.
8. Note any 429 or plan error from Mux and that the app showed the safe message.
9. Publish a lesson with a ready video, then sign in as a learner who is a member of the course's team (not an admin or its lead), open Courses, the course and the lesson, and play the video. It plays with the tokens from `/api/learn/lessons/<id>/playback`.

Steps 10 to 15 check progress. Test assets are only 10 seconds long, so for these set `MUX_TEST_ASSETS=false` and publish a lesson with a video of a few minutes (it counts towards the stored videos). Do them as a learner on the lesson page, not in the lead preview.

10. Play part of the video, leave the lesson, then open it again: it starts where you stopped and "Watched n%" is kept.
11. In a video lesson not yet watched, skip to the end and let it finish: the lesson is not completed.
12. Watch until 90% (`WATCH_THRESHOLD_PERCENT`) is played: "Lesson completed" appears, and the Courses, course and lesson pages show the same progress. For an SOP lesson, open it as a learner, scroll to the last page and press "Mark as read".
13. Leave a lesson open past the token lifetime (the video length plus 1 hour, at least 2 hours) and confirm playback continues.
14. Start the video, switch to another tab for a few minutes while it plays, then come back and reload the lesson: "Watched n%" includes the time played in the background.
15. Play part of a lesson at 2x speed for a few minutes, then reload it: "Watched n%" includes all of that part.
16. With the coach on (`AI_COACH_ENABLED=true`), ask a question in a video lesson whose answer cites the video, then press its "Video m:ss" source, both before and after the video has started: the player moves to that time.
17. In a video lesson you have already watched part of (so it resumes at a later point), press a "Video m:ss" source before the video has started: the player goes to the source's time, and the resume point (Mux Player `startTime`) does not override it once the video loads.
18. With an approved checkpoint in a published video lesson and the coach on for you, play past its time: the player pauses at the checkpoint and shows its question. Then, with a new checkpoint you have not answered, seek past it: its question comes up.

| Step | Question | Answer (works / differs / fails) | Details (error text, status codes) | Date and who |
|---|---|---|---|---|
| 1 | Test-asset direct upload works? | works | Test upload gave a 10 second watermarked video. With `MUX_TEST_ASSETS=false` a 171 second video kept its length. | 7 December 2026, developer and Claude |
| 2 | Webhook shapes match the fixtures? | | | |
| 3 | Captions appear, transcript download works, stored-video cap and its error? | works (cap not checked) | Captions and signed transcript download work (47 segments for 171 seconds). Mux's Free Plan page states 10 stored videos. | 7 December 2026, developer and Claude |
| 4 | 403 for no, expired and wrong token; 200 with a fresh one; signed-only; RS256 signer accepted? | works (expired token not checked) | No token 403, mismatched key ID 403, correct key 200, playback policy signed only. Our RS256 signer is accepted. | 7 December 2026, developer and Claude |
| 5 | CSP violations still logged | as expected | Learner lesson page: inline style attributes and the blocked Google Cast script. The video played. | 7 December 2026, developer and Claude |
| 6 | Resume after offline and after reload? | | | |
| 7 | Asset deleted, shared asset kept? | works (partly) | Removing a draft's copy of a shared video kept the asset; deleting the archived version that held it removed it from Mux (1 asset left). Deleting a draft with its own video not checked. | 7 December 2026, developer and Claude |
| 8 | 429 or plan error shown safely? | | | |
| 9 | A team member who is a learner can play the published video? | works | Checked with the 10 second test video in a headless browser. | 7 December 2026, developer and Claude |
| 10 | Resumes where it stopped? | not confirmed step by step | Developer reports progress works; this step was not named. | 7 December 2026, developer |
| 11 | Skipping to the end leaves the lesson not completed? | not confirmed step by step | Developer reports progress works; this step was not named. | 7 December 2026, developer |
| 12 | Watching 90% completes the lesson? | not confirmed step by step | Developer reports progress works; this step was not named. | 7 December 2026, developer |
| 13 | Playback continues past the token lifetime? | not done | | |
| 14 | Progress recorded with the tab in the background? | not done | | |
| 15 | Progress recorded at 2x speed? | not done | | |
| 16 | Coach video source moves the player, before and after start? | not done | | |
| 17 | Resume point (`startTime`) does not override a coach source's time? | not done | | |
| 18 | Player pauses at a checkpoint, and seeking past an unanswered one brings it up? | not done | | |

## Deployment (Hostinger)
- Node.js web app from this repository, Node 22, framework Express (or Other).
- Build command `npm run build`, entry file `server/index.js`. Every push redeploys.
- Variables are set in hPanel. `UPLOAD_DIR` must be outside `hbuilds` and `public_html`.
- Cron (UTC), the command from section 11 of the specification (`docs/requirements.md`), with Node 22.
- In production these are required: `APP_URL` (must start with `https://`), `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `UPLOAD_DIR`, `SESSION_SECRET`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` (`MAIL_FROM` is also required whenever `SMTP_HOST` is set), and the five Mux values `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_WEBHOOK_SECRET`, `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_PRIVATE_KEY` (`MUX_TEST_ASSETS=true` is refused in production). Set `BOOTSTRAP_ADMIN_EMAIL` for the first start. The cron worker sends the email.
- `NODE_ENV=production` is required on the host. Without it the app refuses to start with an `https://` `APP_URL`, so mail, secure cookies and the other production checks cannot be skipped.
- Check `/api/health`.

## Key rotation, backup and restore
Written and tested in milestone M5.
