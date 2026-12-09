# Task 4 report: lead screens for quizzes

## What changed (client only)
- `client/src/components/lesson/QuizPanel.jsx` (new): lesson editor "Step 4: Quiz". Status in words (No quiz, Drafting, Needs approval, Approved) in a heading badge and a focusable status line; "Draft quiz with AI" (server 503/422/409 reasons shown in an alert; confirmation dialog before an AI draft replaces questions or unsaved edits); polling every 3 s while `draftStatus` is pending (stops on unmount, announces "The AI draft is ready"); failed drafts show `draftError`; question editor (text, four options with radio for the correct one, explanation, read-only source, "Drafted by AI: check it" tag, add, remove, up/down buttons, 3 to 20); Save quiz; Approve quiz disabled with a visible reason (fewer than 3, unsaved edits, drafting); warning that saving removes approval, and a role=status message after saving says so; read-only list for in-review/published/archived versions (in review says to return to draft); loading, error (retry) states; unsaved-changes guard wired through `onGuard('quiz')` and the version-switch dialog.
- `client/src/components/lesson/QuizPreview.jsx` (new): learner-style preview (no scoring, nothing sent). Used inside the panel ("Preview quiz", shows current edits) and as a section of the Preview tab (saved questions; says if unapproved).
- `PublishBar.jsx`: in review, the `no_quiz` problem reads "This version has no approved quiz. Return it to draft to write or draft the quiz and approve it." Problems are only shown for drafts and in-review versions already.
- `LessonEditor.jsx`: mounts the panel; "the quiz" in unsaved names. `LessonPreview.jsx`: quiz section.

## Verification
Headless Chromium (playwright) against a throwaway database on port 3200 with the fake AI (7 s delayed answer), client built to a scratch outDir (not client/dist). Checked at 1280 and 360 (no horizontal scroll): draft, polling to ready, edit, dirty state, save, approve, publish bar turning to "Ready to publish", edit after approval (warning, then "removed the approval"), move/add/remove with focus, preview, replace confirmation and Cancel focus, 503 message with AI off (focus returns to the button), in-review and published read-only views and publish bar wording. Server stopped, database dropped, scratch folder deleted. No server change needed.

## Tests
Full suite: 60 files, 960 passed, 2 skipped.

## Notes
- No client unit tests exist in this repo, so none added.
- The Draft button is not disabled up front when AI is off (the client cannot know); the 503 reason is shown on click.

## Review fixes (items 1 to 5 of task-4-review.md)
1. The panel is keyed `quiz-${version.id}-${version.status}`, so Submit for review and Return to draft reload it. PublishBar gets `quizUnsaved` and disables Submit with "Save your quiz first." (Return to draft needs no guard: a version in review has no editable quiz).
2. Save first checks every question has a correct option: "Question N: choose the correct option.", focus on that question's first radio, and each unmarked question shows "No correct option chosen yet."
3. A 403 or 404 while loading or polling stops polling and shows the no-access state.
4. After a 409 on Save, Approve or Draft the quiz is re-fetched and the page reloaded, so the panel shows the real state (read-only if the version left draft).
5. Option inputs have aria-label "Option A text" etc.
Skipped as instructed: 6 and 7.
Verified in headless Chromium (throwaway database, scratch build, all dropped): unmarked question message, focus and hint; submit turns the panel read-only; return to draft brings the editor back; a stale second tab saving gets the 409 and turns read-only; Submit disabled with unsaved quiz edits. Full suite result in the reply.
