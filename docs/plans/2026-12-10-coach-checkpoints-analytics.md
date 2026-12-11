# Plan: quiz results in reports, AI budget, coach chat and video checkpoints

Branch `ai-coach`, from `lesson-quizzes`. The developer asked on 10 December 2026 to build the plan's Q11 items now: quiz results in Analytics and the CSV, the ask-the-coach chat (FR-AI-04 to FR-AI-06), video checkpoints (FR-AI-03) and the AI budget screen (FR-ADM-03, AI spend). This moves the roadmap's M6 and M7 ahead of M5 (V1 release). `docs/requirements.md` wins; the last task changes it. Next migration: `012` (011 is the quiz draft notice).

Built with subagent-driven development: one task at a time, a reviewer after each, one final whole-branch review.

## Decisions (change one by telling the developer)

- **C1 Approval and switches.** The company approved sending training **text** to OpenAI (9 December). Images are not covered, so screenshots are never sent: the coach uses a screenshot's caption and a description the lead writes (no AI image descriptions). The coach and checkpoints show only when `AI_ENABLED=true` **and** `AI_COACH_ENABLED=true` (new, default false), so the lead can run the section 9 evaluation before learners see it. Leads and admins can use the coach on lessons they manage while it is off for learners (`AI_COACH_ENABLED=leads`).
- **C2 Knowledge base (FR-AI-01).** The published version's transcript segments (video time), its SOP's extracted chunks (page or heading) and its screenshots' caption and lead description, each labelled with a source ID. Over 80,000 tokens (estimated as characters / 4), the passages are chosen with MySQL full-text search on the question (FULLTEXT indexes on `material_chunks.text` and `transcript_segments.text`, migration). No vector database. Unpublished material never reaches the model.
- **C3 Coach answers (FR-AI-04).** One synchronous request (target under 15 s, provider limits as built: 45 s per attempt, one retry, under 100 s). Output `covered`, `answer`, `source_ids`, `conflict`; unknown source IDs are dropped, and an answer with no valid source is shown as not covered. Each source becomes a link: a video time seeks the player, an SOP page opens the reader at that page, a screenshot opens it. Questions up to 1,000 characters, 50 coach requests (asks and checkpoint assessments) per person per UTC day (`AI_DAILY_USER_LIMIT`), counted in MySQL. History is kept per person and lesson, visible only to its author (spec section 12), and sent back to the model as the last 6 turns. No names, emails or IDs go to the model.
- **C4 Escalation (FR-AI-05, FR-AI-06).** When not covered, the coach offers **Ask your team lead**; the learner confirms, and an `escalations` row (type `uncovered`) is made. When `conflict` is true, a `conflict` escalation is recorded without asking, and the coach follows the SOP. The course's team leads (or admins if the team has none) get a `send_email` job. Leads see a **Questions** page (open and answered, their teams' courses only; admins all) and reply; the learner sees the reply in the coach panel and gets an email. A lead can close a conflict with a note. Learners never see conflict escalations.
- **C5 Checkpoints (FR-AI-03).** For video lessons only. A queued job drafts open questions with `expected_answer`, `source_ids` and `video_seconds` (about one per 5 to 8 minutes) from the transcript; a lead edits, removes, adds and approves them, also on a published version (spec section 10 allows it). Approved checkpoints pause the video at their time; seeking past an unanswered one brings up its question. The learner's free-text answer is assessed by the model (`verdict` correct, partial, incorrect, `feedback`, `source_ids`); it is saved, may be retried, and the best verdict counts. If the AI fails or the budget is reached, the answer is saved as `pending` and a queued job assesses it later; the learner may go on watching. Checkpoints do **not** count toward lesson completion (FR-PRG-02 names only the video, the SOP and the quiz).
- **C6 Budget (FR-ADM-03, section 9).** Every `ai_usage` row gets an estimated cost from per-model prices in settings (`AI_PRICE_INPUT_PER_MTOK`, `AI_PRICE_OUTPUT_PER_MTOK`, US dollars per million tokens, checked against the current OpenAI price page and filled in `.env.example` as defaults). With `AI_MONTHLY_BUDGET_USD` set, all AI work stops for the rest of the UTC month once spend reaches it (drafts fail with the reason, the coach says it is unavailable, checkpoint answers wait as pending). Every active admin gets one email at 80% and one at 100% each month. Admins get an **AI usage** screen: this month and the last 6 by task, calls, tokens, estimated cost, failures, budget and percentage used. No person appears on it.
- **C7 Quiz results in reports.** The lead and admin report gets, per person and course, quizzes passed out of quizzes required and the average best score; the person detail shows each lesson's best score, attempts and pass. `report.csv` gets the columns "Quizzes passed", "Quizzes required" and "Average quiz score". Same scope rule (`enrolments`), same fixed number of queries. Learners see only their own results on their pages.
- **C8 Evaluation (section 9).** Not automated. README gets the procedure (20 covered and 5 uncovered questions, pass mark, repeat after a model or prompt change) and the coach stays at `leads` until the team lead has passed it.

## Tasks

### Task 1: Quiz results in Analytics and the CSV (C7)
Server (`reports.js`, query-count test kept), CSV columns, Analytics screen columns and person detail, tests for scope and agreement with `judgeCourse`.

### Task 2: AI cost, budget stop and the AI usage screen (C6)
Migration (cost column), price settings, the monthly budget check inside the provider module before any call, 80% and 100% emails once per month, `GET /api/admin/ai-usage` (admins only, 403 for others), the screen in the admin area of the sidebar, tests (budget reached stops drafts, emails sent once, no person in the response).

### Task 3: Knowledge base and screenshot descriptions (C1, C2)
Lead edits a screenshot's description (lesson editor, published versions too), FULLTEXT migration, `server/services/coachSources.js` (published version only, labelled sources, links per source, full-text selection over the limit), tests (unpublished and unassigned material never included, selection over the limit, labels and escaping).

### Task 4: Coach API and escalation (C3, C4)
`/api/coach`: `GET /lessons/:id` (history, switches, remaining requests), `POST /lessons/:id/ask`, `POST /messages/:id/escalate`; `/api/escalations` for leads and admins: list, reply, close. Migration (`coach_messages`, `escalations`), daily limit, conflict recording, emails, access through `learning.js` for learners and `permissions.js` for leads. Tests with the fake model: permissions across roles and teams, history privacy, limit, invalid sources, conflict, uncovered flow, budget, prompt injection kept as data.

### Task 5: Coach and Questions screens
Coach panel on the learning page (right column on desktop, under the video below 1024 px, hidden when off), source links that seek the video, open the SOP page or a screenshot, the escalation offer, replies; lead **Questions** page with reply and close; sidebar entry with an open count. All states, 360 px, keyboard, WCAG AA, headless-browser check.

### Task 6: Checkpoints server (C5)
Migration (`checkpoints`, `checkpoint_answers`), draft job from the transcript, lead endpoints (edit and approve also on published versions, copy to new drafts as unapproved), learner endpoints (list approved, answer with assessment, pending fallback job), limits and budget, tests.

### Task 7: Checkpoint screens
Lead checkpoint editor in the lesson editor (video lessons), player pauses at checkpoints and on seeking past an unanswered one, answer box with feedback and retry, pending state. Headless-browser check with a fake player clock where real Mux is absent.

### Task 8: Spec, docs and whole check
Spec: FR-AI-01 to FR-AI-06, FR-ADM-03, phases (coach and checkpoints built ahead of M5 by developer decision), sections 7, 9, 10, 11, 12, 13 and 15; README (settings, evaluation procedure, switches), CLAUDE.md, roadmap. `npm test` three times; whole check with the fake model on a throwaway database. Say what was not checked (real OpenAI, real Mux pauses, phone, screen reader).

## Final steps

Final whole-branch review (opus), one fix wave, scoped re-review, build to `client/dist`, restart the app on port 3300, report. Do not push unless the developer asks.
