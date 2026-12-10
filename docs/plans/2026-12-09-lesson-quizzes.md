# Plan: lesson quizzes (AI-drafted, lead-approved)

Branch `lesson-quizzes`, from `sop-reader`. Design: `2026-12-08-sop-lessons-and-quizzes-design.md` (approved). Spec: `docs/requirements.md` wins; Task 6 changes it. Pull request order matters: `sop-reader` goes first.

Built with subagent-driven development: one task at a time, a reviewer after each, one final whole-branch review. Tests first, permission tests for every new endpoint, migrations safe to repeat (next is `010`).

## Decisions (change one by telling the developer)

- **Q1 Company approval.** The code is built and tested with a fake model. `AI_ENABLED=false` stays the default, so nothing is sent to OpenAI until the developer turns it on after the company approves. With it off, leads write questions by hand.
- **Q2 Data.** `quizzes` (one per lesson version: `status` `draft|approved`, `draft_status` `none|pending|ready|failed`, `draft_error`, `approved_by`, `approved_at`) and `quiz_questions` (version, position, `question`, `options` JSON of exactly 4 texts, `correct_index`, `explanation`, `source_ref`, `ai_drafted`). `quiz_attempts` (user, version, `score_percent`, `passed`, `answers` JSON, `created_at`). `ai_usage` (task, model, tokens in and out, latency ms, outcome, created_at). No names, emails or user IDs ever go to the model.
- **Q3 Size.** 10 questions for an SOP lesson, 5 for a video lesson, as the AI default. A lead may keep 3 to 20 approved questions (hand-written quizzes too).
- **Q4 Versions.** A new draft copies the questions with `status` back to `draft`: the lead presses Approve again (one click) because the material may have changed. Editing questions on a published version is not allowed; edit the draft.
- **Q5 Publishing.** A lesson version needs an approved quiz to be published (spec FR-PUB-02 to change). Versions already published stay published and keep working without one.
- **Q6 Completion.** A lesson is complete when the watch or read condition holds and, if the published version has an approved quiz, the best attempt on it is at least 80% (`QUIZ_PASS_PERCENT`, one constant). Lessons completed earlier stay completed and are never asked for a quiz (design rule). Computed only in `judgeCourse` (`server/services/progress.js`), so every screen and report agrees.
- **Q7 Unlock.** The server refuses an attempt until the watch or read condition holds (409, `locked`). The page shows the quiz as locked with the reason in words.
- **Q8 Answers.** Questions are sent without `correct_index` or `explanation`. After a submit the learner gets the score, pass or not, and for each question whether it was right; for wrong ones the correct option and the explanation (training, free retries). Changed by the developer on 10 December: wrong ones get the explanation only, never the correct option. The best score counts. Retry is free; each attempt is stored.
- **Q9 AI draft.** A queued job `draft_questions` reads the published-or-draft version's material (SOP: `material_chunks` text; video: `transcript_segments`, needs a transcript that is ready), calls one provider module (`server/ai/`), validates the structured result on the server and stores it as unapproved questions. Scanned PDFs (`no_text`), missing or failed transcripts, or `AI_ENABLED=false` say so in words and leave the lead to write by hand. An AI failure or reached budget sets `draft_status` failed with a message; nothing else breaks.
- **Q10 Provider.** Official `openai` package, Responses API, `store: false`, structured JSON schema, no tools or streaming, 45 s timeout per attempt, retry once on rate limit or server error, whole call under 100 s, model from `OPENAI_MODEL_AUTHORING` falling back to `OPENAI_MODEL`. Check the current OpenAI documentation first (spec section 9, CLAUDE.md). Text in the material is data; the prompt says to ignore instructions in it. A lead may start at most 20 drafts a day (constant, one place). Log every call in `ai_usage`.
- **Q11 Not in this plan.** Quiz results in Analytics and CSV for leads (spec section 12 says leads see them), the ask-the-coach chat, video checkpoints, the monthly budget screen. Say so in the final report.

## Tasks

### Task 1: Quiz data, lead endpoints, copying, publishing rule
- [ ] Migration `010_quizzes.sql` (Q2).
- [ ] `server/services/quizzes.js`: read a quiz, replace its questions (validate: 4 non-empty options, `correct_index` 0 to 3, 3 to 20 questions, length limits), approve (needs valid questions, only on a draft version, locks the version via `lockDraftVersion`), copy to a new draft (hook into `server/services/publishing.js` where materials are copied), delete with the version.
- [ ] `server/routes/quizzes.js`, mounted in `server/app.js`: `GET /api/versions/:id/quiz`, `PUT /api/versions/:id/quiz` (questions), `POST /api/versions/:id/quiz/approve`. Same management permission as materials (404 for what the person may not manage, 403 for learners), same locks, same audit entries (approve).
- [ ] `publishProblems`: code `no_quiz` "Write or draft the quiz and approve it." when the version has no approved quiz.
- [ ] Tests (`tests/quizzes.test.js`): validation, permissions across roles and teams, locks and the copy on a new draft, publish refused and allowed, audit. Update existing publishing tests and `tests/helpers/content.js` (a helper that gives a version an approved quiz) so the suite stays green.

### Task 2: AI provider, draft job, usage log
- [ ] `server/ai/` provider module (Q10) with an injectable client; a fake in `tests/helpers/fakeAi.js`; config for `AI_ENABLED`, key, models (already in `.env.example`; add the daily draft limit only if it is configurable, otherwise a constant).
- [ ] `server/handlers/draftQuestions.js` registered in the worker: loads the material, builds the prompt (sources labelled, count by kind, instruction to use only the sources, multiple choice with 4 options, one correct, short explanation, a `source_ref` naming the page or time), validates, stores questions with `ai_drafted=1`, sets `draft_status`. Retries only on transient errors.
- [ ] `POST /api/versions/:id/quiz/draft` (queues the job: 409 if one is pending, if the version is not a draft, or the daily limit is reached; 503 with a clear message if `AI_ENABLED` is false). `GET /api/versions/:id/quiz` carries `draft_status` and `draft_error`.
- [ ] Tests: schema validation rejects bad output (wrong option count, `correct_index` out of range, duplicate questions), injection text in material stays data (the fake receives it quoted), failure and timeout paths, no personal data in the request, limit and permissions. No test calls OpenAI.

### Task 3: Learner quiz and completion rule
- [ ] `GET /api/learn/lessons/:id/quiz` (questions without answers, `locked` state with reason, best score, attempts count), `POST /api/learn/lessons/:id/quiz/attempts` (Q7, Q8; stores the attempt; stores completions through `recordCompletions` as the progress routes do). Access only through `server/services/learning.js`.
- [ ] `judgeCourse` and the queries behind it (`courseContent`, `personFacts`) take quiz facts for the published version (Q6). `reports.js` resume suggestions and team progress use the same function, nothing duplicated.
- [ ] Tests: unlock rule, scoring (80% boundary), best score counts, never sends answers before submit, learner cannot see an unapproved quiz or another team's lesson (404), a lesson completed earlier stays complete after a quiz appears on a new version, course and dashboard percentages agree, throttling of repeated attempts is not needed (free retries).

### Task 4: Lead screens
- [ ] Lesson editor step "Quiz": status in words (No quiz, Drafting, Needs approval, Approved), **Draft quiz with AI** (disabled with the reason when off, scanned, or no transcript), question editor (edit text, four options, mark the correct one, explanation; add, remove, reorder with buttons), Save, **Approve quiz**. Preview of the quiz as a learner sees it. Publish bar shows the new `no_quiz` problem.
- [ ] Polling while drafting, loading, empty, error and no-access states, 360px, keyboard, focus after each action, status in words. Headless-browser check at 360 and 1280px.

### Task 5: Learner screen
- [ ] Quiz section below the video or SOP on the lesson page: locked (reason), questions as radio groups, Submit, result (score, pass or not, wrong answers with explanation), Try again, **Next lesson** after a pass. Completion banner and course progress update. Announcements without duplicates; keyboard, 360px, WCAG AA. Headless-browser check as lead and learner.

### Task 6: Spec, docs and whole check
- [ ] Spec: FR-PRG-02 (quiz now V1), FR-AI-02 and FR-AI-03 (end-of-lesson multiple choice; video checkpoints stay V2), FR-PUB-02, phase table, sections 7, 9, 10 (`quizzes`, `quiz_questions`, `quiz_attempts`, `ai_usage`) and 11 (new endpoints). List every changed sentence.
- [ ] README, CLAUDE.md (current state, migrations start at 011, quiz rule), roadmap, design document ("built").
- [ ] `npm test` three times; whole check on a throwaway database with the fake model: lead drafts, edits and approves; publishes; learner is locked, reads, fails, retries, passes; progress and dashboard agree. Say what was not checked (real OpenAI, real phone, screen reader).

## Final steps

Final whole-branch review (opus), one fix wave, scoped re-review, final verification (build to `client/dist`, restart the app on port 3300), report. Do not push unless the developer asks.
