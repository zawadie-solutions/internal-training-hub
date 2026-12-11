# Design: SOP lessons, on-screen reading and lesson quizzes

Approved by the developer on 8 December 2026. **The reading half is built** on branch `sop-reader` (plan `2026-12-08-sop-reader.md`, not merged): SOP lessons, the on-screen reader and Mark as read. **The quizzes are built** on branch `lesson-quizzes` (plan `2026-12-09-lesson-quizzes.md`, decisions Q1 to Q11, not merged; it follows `sop-reader`).

`docs/requirements.md` was changed for the reading half (FR-DOC-01, FR-PUB-02, FR-LRN-01, FR-PRG-02, sections 7, 10 and 11). It was changed again for the quizzes (FR-PRG-02, FR-AI-02, FR-AI-03, FR-PUB-02, sections 5, 7, 9, 10, 11 and 15).

## Why

SOPs are internal documents, so learners read them in the app instead of downloading them. A quiz at the end of each lesson checks that it was understood.

## Learner

- A course is one numbered list of lessons, each marked **Video** or **SOP**, with its status.
- A lesson is one page, top to bottom: watch or read, quiz, next lesson.
- An SOP is shown page by page inside the app, with no download or print button. **Mark as read** is available once the last page has been shown.
- The quiz unlocks when the video is watched (90%) or the SOP is read.
- Quiz answers are multiple choice. The learner sees the score and which answers were wrong, and retries freely. The best score counts. The pass mark is 80%.
- A lesson with a quiz is complete only once the quiz is passed.

## Team lead

1. Adds a lesson and chooses Video or SOP. An SOP lesson has one PDF, TXT or MD file.
2. Presses **Draft quiz with AI**. Drafting is a queued job: 10 questions for an SOP lesson, 5 for a video lesson.
3. Edits, removes or adds questions, then approves them. Learners never see unapproved questions.
4. Publishes. Publishing needs an approved quiz. If the AI is unavailable, the lead writes the questions by hand.

## Rules for what already exists

- Lessons already completed stay completed and do not ask for a quiz.
- The course-wide SOP upload is removed. Existing course SOPs are not converted (R3 of the reader plan: on 8 December the only database held none and nothing is deployed).
- Word files are no longer accepted. Existing Word SOPs are uploaded again as PDF.
- Leads and admins can still download SOPs from the editing screens. No one can from the learning pages.
- A scanned PDF has no readable text, so its quiz is written by hand.
- Screenshots are unchanged.

## Not included

- The ask-the-coach chat (FR-AI-04 to FR-AI-06) and questions that pause a video (FR-AI-03) come later.
- Downloading is discouraged, not prevented: anything shown on screen can be copied. The reader gives the file only to the reader, links inside a PDF are not clickable, and there is no download or print button.

## Spec changes this will need

FR-DOC-01 (file types, no learner download), FR-PRG-02 (quiz part of completion), FR-AI-02 and FR-AI-03 (end-of-lesson multiple choice), the phase table (quizzes move ahead of the rest of V2), the learning page screen, and the data model for questions and attempts.

## Needed before the quiz work

- `OPENAI_API_KEY` in `.env`, with a monthly spend limit on the OpenAI project.
- Company approval to send training material to OpenAI.
- A check of the current OpenAI documentation (spec section 9).

## To settle in the implementation plan

- How PDF pages are drawn in the app. The browser's own PDF viewer has download and print buttons, so it does not fit; a self-hosted renderer is the likely choice and must work under the current content security policy.
