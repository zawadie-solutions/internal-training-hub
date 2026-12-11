-- Learn page redesign (plan 2026-12-11, D1 and D2; FR-AI-03, FR-AI-04, FR-AI-05). Safe to run again.
-- D1: checkpoint answers are no longer recorded. A result is shown to the learner and then gone, so the table and every
-- answer in it go. Checkpoints themselves (and their drafts) stay.
DROP TABLE IF EXISTS checkpoint_answers;

-- D2: why a coach answer is not an answer: not covered by the lesson (may be sent to the team lead), or covered later in
-- the video than the person has watched (never sent on). NULL for an answer. Older rows stay NULL and are read from covered.
SET @m016 = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'coach_messages' AND column_name = 'reason') = 0, 'ALTER TABLE coach_messages ADD COLUMN reason ENUM(''not_covered'', ''watch_more'') NULL AFTER covered', 'DO 0');
PREPARE m016 FROM @m016;
EXECUTE m016;
DEALLOCATE PREPARE m016;
