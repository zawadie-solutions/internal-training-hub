-- Lesson quizzes (plan 2026-12-09, Q2). One quiz per lesson version; it goes with the version if that is deleted.
-- JSON is kept as text with a validity check, like the other JSON columns, so MariaDB and MySQL read it the same way.
CREATE TABLE IF NOT EXISTS quizzes (
  lesson_version_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  status ENUM('draft', 'approved') NOT NULL DEFAULT 'draft',
  draft_status ENUM('none', 'pending', 'ready', 'failed') NOT NULL DEFAULT 'none',
  draft_error VARCHAR(500) NULL,
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT quizzes_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE CASCADE,
  CONSTRAINT quizzes_approver_fk FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS quiz_questions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lesson_version_id BIGINT UNSIGNED NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  question VARCHAR(500) NOT NULL,
  options TEXT NOT NULL,
  correct_index TINYINT UNSIGNED NOT NULL,
  explanation VARCHAR(1000) NOT NULL DEFAULT '',
  source_ref VARCHAR(200) NULL,
  ai_drafted TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY quiz_questions_position (lesson_version_id, position),
  CONSTRAINT quiz_questions_options_json CHECK (JSON_VALID(options)),
  CONSTRAINT quiz_questions_correct CHECK (correct_index <= 3),
  CONSTRAINT quiz_questions_quiz_fk FOREIGN KEY (lesson_version_id) REFERENCES quizzes (lesson_version_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every attempt is kept; the best one counts (Q8).
CREATE TABLE IF NOT EXISTS quiz_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  lesson_version_id BIGINT UNSIGNED NOT NULL,
  score_percent TINYINT UNSIGNED NOT NULL,
  passed TINYINT(1) NOT NULL,
  answers TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY quiz_attempts_person (user_id, lesson_version_id),
  CONSTRAINT quiz_attempts_answers_json CHECK (JSON_VALID(answers)),
  CONSTRAINT quiz_attempts_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT quiz_attempts_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per call to the AI provider. No names, emails or user ids (Q2).
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  task VARCHAR(50) NOT NULL,
  model VARCHAR(100) NOT NULL,
  tokens_in INT UNSIGNED NOT NULL DEFAULT 0,
  tokens_out INT UNSIGNED NOT NULL DEFAULT 0,
  latency_ms INT UNSIGNED NOT NULL DEFAULT 0,
  outcome VARCHAR(50) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ai_usage_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
