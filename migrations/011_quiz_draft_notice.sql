-- What the lead is told about the last AI draft (decision of 10 December, FR-AI-02): today only that the material was
-- too long and was cut. Cleared when the next draft starts. Safe to run again.
SET @m011 = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'quizzes' AND column_name = 'draft_notice') = 0, 'ALTER TABLE quizzes ADD COLUMN draft_notice VARCHAR(500) NULL AFTER draft_error', 'DO 0');
PREPARE m011 FROM @m011;
EXECUTE m011;
DEALLOCATE PREPARE m011;
