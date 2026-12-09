-- The comment left when a version in review is returned to draft (FR-PUB-04). One per version: the latest.
-- It is cleared when the version is submitted again, and goes with the version if that is deleted.
CREATE TABLE IF NOT EXISTS review_notes (
  lesson_version_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  comment VARCHAR(1000) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT review_notes_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE CASCADE,
  CONSTRAINT review_notes_author_fk FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
