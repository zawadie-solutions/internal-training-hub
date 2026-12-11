-- A lesson is a video or an SOP document, chosen when it is made. Safe to run again.
SET @m009 = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'lessons' AND column_name = 'kind') = 0, 'ALTER TABLE lessons ADD COLUMN kind ENUM(''video'', ''sop'') NOT NULL DEFAULT ''video'' AFTER course_id', 'DO 0');
PREPARE m009 FROM @m009;
EXECUTE m009;
DEALLOCATE PREPARE m009;
