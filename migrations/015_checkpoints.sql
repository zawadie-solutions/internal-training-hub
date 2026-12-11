-- Video checkpoints (plan 2026-12-10, C5; FR-AI-03). Safe to run again. A checkpoint belongs to one lesson version and
-- goes with it; a new draft copies them unapproved. Leads may change and approve them on a draft or the published
-- version (spec section 10). Learners see approved ones of the published version only, never the expected answer.
CREATE TABLE IF NOT EXISTS checkpoints (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lesson_version_id BIGINT UNSIGNED NOT NULL,
  video_seconds INT UNSIGNED NOT NULL,
  question VARCHAR(500) NOT NULL,
  expected_answer VARCHAR(1000) NOT NULL DEFAULT '',
  source_refs TEXT NULL,
  ai_drafted TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('draft', 'approved') NOT NULL DEFAULT 'draft',
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY checkpoints_version (lesson_version_id, video_seconds),
  CONSTRAINT checkpoints_refs_json CHECK (source_refs IS NULL OR JSON_VALID(source_refs)),
  CONSTRAINT checkpoints_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE CASCADE,
  CONSTRAINT checkpoints_approver_fk FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The AI draft of a version's checkpoints (one row per version once a draft was asked for).
CREATE TABLE IF NOT EXISTS checkpoint_drafts (
  lesson_version_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  status ENUM('none', 'pending', 'ready', 'failed') NOT NULL DEFAULT 'none',
  error VARCHAR(500) NULL,
  notice VARCHAR(500) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT checkpoint_drafts_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every answer a person gives is kept; the best verdict per checkpoint counts. An answer waits as pending while the AI
-- is unavailable and is assessed later by a queued job. pending_key is the checkpoint id while the answer is pending
-- and NULL after, so one person has at most one pending answer per checkpoint (NULLs do not clash in a unique key).
CREATE TABLE IF NOT EXISTS checkpoint_answers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  checkpoint_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  answer TEXT NOT NULL,
  status ENUM('pending', 'assessed', 'failed') NOT NULL DEFAULT 'pending',
  pending_key BIGINT UNSIGNED NULL,
  verdict ENUM('correct', 'partial', 'incorrect') NULL,
  feedback TEXT NULL,
  sources TEXT NULL,
  error VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  assessed_at DATETIME(3) NULL,
  UNIQUE KEY checkpoint_answers_pending (user_id, pending_key),
  KEY checkpoint_answers_person (checkpoint_id, user_id, id),
  CONSTRAINT checkpoint_answers_sources_json CHECK (sources IS NULL OR JSON_VALID(sources)),
  CONSTRAINT checkpoint_answers_checkpoint_fk FOREIGN KEY (checkpoint_id) REFERENCES checkpoints (id) ON DELETE CASCADE,
  CONSTRAINT checkpoint_answers_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
