-- A material belongs to a lesson version (screenshots, older SOPs) or to a course (one SOP for all its lessons).
-- The application enforces "exactly one owner": MySQL does not allow a CHECK on these foreign key columns.
-- One guarded ALTER: it applies as a whole or not at all, and running the file again does nothing.
SET @m004 = IF(
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'materials' AND column_name = 'course_id') = 0,
  'ALTER TABLE materials MODIFY lesson_version_id BIGINT UNSIGNED NULL, ADD COLUMN course_id BIGINT UNSIGNED NULL AFTER lesson_version_id, ADD KEY materials_course (course_id, position), ADD CONSTRAINT materials_course_fk FOREIGN KEY (course_id) REFERENCES courses (id) ON DELETE CASCADE',
  'DO 0');
PREPARE m004 FROM @m004;
EXECUTE m004;
DEALLOCATE PREPARE m004;
