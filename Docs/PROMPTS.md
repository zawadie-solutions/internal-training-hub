# Stitch prompts: Internal Training Hub (Version 1)

## How to use this

1. Create a new project at stitch.withgoogle.com and choose a web (desktop) design.
2. At the start of the project, attach `DESIGN.md` from this folder. Also upload the logo (`Zawadie Logo.png` in this folder) and, if you have them, the two mockups (team browser and learning page).
3. Paste **Prompt 0**, then the screen prompts one at a time, in order. Wait for each screen and fix it before moving on.
4. Refine with one or two changes per message. Name the screen and the element, for example: *On the Teams screen, make the "Access Learning Portal" button full width.*
5. After a screen looks right, run the two **follow-up prompts** at the end for it.
6. Keep prompts short. If you merge several, Stitch may drop parts.
7. Do not upload the requirements document, real employee names, customer data or screenshots that show them.
8. When a screen is approved, save its image and code into `exports/` in this folder. The code is a visual reference: the app itself is built in React with Tailwind.

Each block below is copied whole.

## Prompt 0: project brief

```text
Design a desktop web app called "Internal Training Hub" for Zawadie Solutions. New employees learn internal processes from videos, written procedures (SOPs) and screenshots recorded by team leads. It is private: people join by invitation only.

Three roles: Learner (sees assigned training and own progress), Team lead (also creates and publishes lessons for own teams and sees their learners' progress), Admin (everything, plus people and assignments).

Teams: Pre-Setup, P. Verification, Mutual, Data Entry, Dispute, BAM Review.

Layout for every signed-in screen: left sidebar with logo and navigation, top bar with page title and user menu, content in cards. Navigation: Dashboard, My Courses, Teams for everyone; Media Hub and Analytics for leads and admins; People and System status for admins only.

Follow the attached design system. Use invented names and realistic sample data. Do not design search, a process library or an AI helper.

Start with the app layout only, shown as an admin with the Dashboard selected.
```

## Prompt 1: dashboard (learner)

```text
Screen: Dashboard, for a learner. Show the learner's navigation only.
Top: greeting with first name and a large "Resume lesson" card with video thumbnail, course and lesson title, progress bar and a primary "Resume lesson" button.
Below: "Assigned to you" list of courses with team, progress percentage, due date and status badge (Not started, In progress, Completed, Overdue). Overdue items come first.
Small summary: courses assigned, completed, due this week.
```

## Prompt 2: my courses

```text
Screen: My Courses. Grid of course cards: team colour strip, title, short description, number of lessons, progress bar with percentage, due date or "No due date", status badge, and a button reading Start, Continue or Review. Filter tabs: All, In progress, Not started, Completed.
```

## Prompt 3: teams

```text
Screen: Teams, visible to everyone. Grid of six team cards: team name, team lead, member count, progress bar and an "Access Learning Portal" button. For learners the progress is their own; for leads and admins it is the team average.
Show two teams the user has no training in as locked: lock icon, name, lead and member count, no progress, disabled button, short explanation.
```

## Prompt 4: learning page

```text
Screen: Lesson page, for a learner. One content column, in this order:
1. Large video player with captions button, with a note "Resumed at 04:12".
2. Lesson title, course name, and a completion checklist: "Watch 90% of the video" (progress shown) and "Read the SOPs".
3. Lesson list with numbered lessons, duration, required marker, completion ticks and the current lesson highlighted.
4. Tabs "SOPs" and "Screenshots". SOPs show a readable document preview, a Download button and a "Mark as read" button. Screenshots show an ordered gallery, each with its caption.
Buttons for previous and next lesson. No AI coach or chat panel.
```

## Prompt 5: media hub

```text
Screen: Media Hub, for a team lead. Page header with "New course" button and a storage notice "7 of 10 videos stored".
List of the lead's courses. Each expands to ordered lessons that can be dragged to reorder, with a required toggle, version status badge (Draft, In review, Published, Archived) and video status badge (Uploading with percentage, Processing, Ready, Failed with Retry).
Also show the message used when a new upload is refused because the video limit is reached.
```

## Prompt 6: lesson editor and publishing

```text
Screen: Lesson editor, for a team lead. Title and summary fields, then steps shown as sections:
1. Video: drag and drop upload, progress bar, "Resume upload" after an interruption, then Processing and Ready.
2. SOPs: PDF, DOCX, TXT or MD, up to 20 MB, with text extraction status, Retry on failure, and a warning for scanned PDFs with no text.
3. Screenshots: PNG, JPEG or WebP, up to 5 MB, each needs a caption, drag to order, and a required checkbox "I confirm customer and personal data is hidden".
4. Transcript: editable timed lines beside a small video, with a "Mark transcript as checked" button.
Sticky side panel: status (Draft), publish checklist (title added, video ready, transcript checked), "Preview" and "Submit for review" buttons. Publishing stays disabled until the checklist is complete. Note that editing a published lesson creates a new draft.
```

## Prompt 7: analytics

```text
Screen: Analytics, for an admin. Summary tiles: active learners, courses completed, overdue assignments. Filters: team, course, person, status. Tabs "By person", "By team", "By course", each a table with progress bars, due date, status badge and last activity. "Export CSV" button. Overdue rows are clearly marked in words and colour.
```

## Prompt 8: people (admin)

```text
Screen: People, for an admin. Tabs "People" and "Bundles".
People: table with name, email, role, teams, status (Invited, Active, Deactivated), and a row menu: Edit, Assign training, Resend invite, Deactivate or Reactivate. "Invite person" opens a side panel: email, role (Admin, Team lead, Learner), teams, courses or bundles to assign, optional due date.
Bundles: named groups of courses, with buttons to create a bundle and to apply it to all members of a team.
Include the confirmation dialog for Deactivate: access ends at once, progress history is kept.
```

## Prompt 9: system status (admin)

```text
Screen: System status, for an admin. Health tiles: failed jobs, last background worker run, stuck videos, disk use, stored videos (of 10). Below, a list of failed jobs with Retry, then an audit log table (when, who, action, target) with filters for action and person.
```

## Prompt 10: sign-in screens

```text
Screens without the sidebar, centred card with logo:
A. Log in: email, password with show/hide, "Forgot password?", and a general error "Incorrect email or password". No sign-up link.
B. Accept invite: shows the invited email, fields for name, password (at least 12 characters, with a live hint) and confirm password. Include the "This invite link has expired or was already used" version.
C. Forgot password: email field, then the confirmation "If an account exists for that address, we have sent a reset link."
D. Set a new password, including the expired link version.
```

## Follow-up prompts (run for each screen)

```text
For this screen, show four extra versions: loading (skeleton placeholders), empty (why it is empty and the next step), error (what went wrong and a "Try again" button) and no access (the person is not allowed to open it, with a way back to the Dashboard).
```

```text
Show this screen at 360px phone width. The sidebar becomes a menu button, cards stack in one column, tables become stacked cards, and nothing scrolls sideways.
```

## Later: AI coach (Version 2, not now)

```text
Add an AI coach to the Lesson page: a right-hand panel on desktop that moves under the video below 1024px. It answers questions about the current lesson, each answer linking to a video time, SOP section or screenshot. When the material does not cover a question, it says so and offers "Ask my team lead", and the lead's reply appears in the same panel. Also show the video paused at a checkpoint question with an answer box, feedback (Correct, Partly correct, Incorrect) and "Try again".
```
