-- The coach's knowledge base (plan 2026-12-10, C1 and C2; FR-AI-01). Safe to run again.
-- A screenshot's description, written by a lead (the image is never sent to the AI). Editable on a published version.
SET @m013a = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'materials' AND column_name = 'description') = 0, 'ALTER TABLE materials ADD COLUMN description VARCHAR(2000) NOT NULL DEFAULT '''' AFTER caption', 'DO 0');
PREPARE m013a FROM @m013a;
EXECUTE m013a;
DEALLOCATE PREPARE m013a;

-- Full-text search on transcript segments, to choose passages when a lesson is over the size limit (material_chunks
-- has had its FULLTEXT index since 003).
SET @m013b = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'transcript_segments' AND index_name = 'transcript_segments_text') = 0, 'ALTER TABLE transcript_segments ADD FULLTEXT KEY transcript_segments_text (text)', 'DO 0');
PREPARE m013b FROM @m013b;
EXECUTE m013b;
DEALLOCATE PREPARE m013b;
