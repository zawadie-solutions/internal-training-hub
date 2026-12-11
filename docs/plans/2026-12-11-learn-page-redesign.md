# Learn page redesign, coach scope by progress, checkpoints not recorded

Branch `learn-page-redesign` from `main` (aa68aa6). Developer decisions of 11 December 2026 (second batch), given in chat and in answers to four questions.

## Decisions

- **D1 Checkpoints are not recorded.** A checkpoint result is shown to the learner and then gone: no answer text, verdict or "answered" mark is stored. The player pauses at every checkpoint every time it plays over one (the learner can continue without answering). If the AI is busy, unavailable or the budget is used up, the learner is told to try again later and the request is given back (with the budget used up no request is used at all); an answer the AI was paid for but that could not be used keeps its request (502 `NOT_ASSESSED`), and the learner answers again. There are no pending answers and no assessment job. Checkpoint feedback uses only the transcript the person has watched up to the checkpoint. Existing `checkpoint_answers` rows are removed. Leads still draft, edit and approve checkpoints as before.
- **D2 The coach only answers from what the learner has covered.** Video lessons: transcript text only from the parts the person has watched (their stored watched ranges); screenshots always. If the answer is only in a part not yet watched, the coach says so in a fixed sentence ("This is covered later in the video. Keep watching, then ask again.") and never reveals it; a cited source outside the watched parts makes the answer count as "later". SOP lessons: the coach answers only once the person has marked the SOP as read; before that it says to read the SOP and mark it as read first, with no AI call and no request used. The same rule applies to leads and admins using the coach.
- **D3 Retention.** `ai_usage` (and `ai_budget_alerts`) kept for this month and the previous calendar month; the AI usage screen shows those two months. `audit_log` kept 12 months. Both purged by the daily `cleanup`.
- **D4 Coach evaluation pass mark confirmed:** at least 18 of 20 covered questions correct with a valid source, and all 5 uncovered declined.
- **D5 Design.** Apply `docs/design/learn_page_with_coach_AI/` (code.html, screen.png) to the learner lesson page: breadcrumb, video with a "Paused at checkpoint" chip, checkpoint card under the video (Correct / Partly correct / Incorrect chips, answer box, feedback, "Try again", "Submit & continue"), lesson title block with course and team, "Completion checklist" card, numbered "Course lessons" list with Required and Current marks, the Screenshots tab, previous and next lesson buttons, and the coach panel (header with lesson chip, source chips, "Ask my team lead", the lead's reply card, input at the bottom). Keep the rules: no SOP download for learners, and a lesson stays either a video or an SOP (no SOP tab inside a video lesson). Every reddish background in the whole app (page, sections, divs, cards: the `page`, `surface-low`, `surface-high` tokens and `rose-*` backgrounds) becomes a thin gray; primary buttons, links and status colours stay.

## Tasks

1. Server: D1 (API without stored answers, migration 016 dropping answers safely, job and cleanup sweep removed), D2 (coach scope), D3 (purge, AI usage screen months). Tests first.
2. Client: D5 redesign and gray theme, then the checkpoint card and coach panel on the new APIs from task 1.
3. Spec, README, CLAUDE.md for D1 to D5; full suite three times; headless check at 1280 and 360 px.

Final review, one fix wave, build to `client/dist`, restart on 3300. Do not push or merge unless the developer asks.
