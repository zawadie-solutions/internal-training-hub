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
