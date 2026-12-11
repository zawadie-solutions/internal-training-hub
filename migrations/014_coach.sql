-- The ask-the-coach chat and escalations (plan 2026-12-10, C3 and C4, FR-AI-04 to FR-AI-06). Safe to run again.
-- History is kept per person and lesson and shown only to its author. A message keeps its lesson when the version it
-- was answered from is deleted (lesson_version_id becomes NULL), so history survives new versions.
CREATE TABLE IF NOT EXISTS coach_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  lesson_id BIGINT UNSIGNED NOT NULL,
  lesson_version_id BIGINT UNSIGNED NULL,
  role ENUM('learner', 'coach') NOT NULL,
  question_id BIGINT UNSIGNED NULL,
  content TEXT NOT NULL,
  covered TINYINT(1) NULL,
  conflict TINYINT(1) NOT NULL DEFAULT 0,
  sources TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY coach_messages_person (user_id, lesson_id, id),
  CONSTRAINT coach_messages_sources_json CHECK (sources IS NULL OR JSON_VALID(sources)),
  CONSTRAINT coach_messages_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT coach_messages_lesson_fk FOREIGN KEY (lesson_id) REFERENCES lessons (id) ON DELETE CASCADE,
  CONSTRAINT coach_messages_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE SET NULL,
  CONSTRAINT coach_messages_question_fk FOREIGN KEY (question_id) REFERENCES coach_messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A question the material does not cover, sent on by the learner (uncovered), or a disagreement the coach found in the
-- material (conflict, recorded without asking and never shown to the learner). One of each type per coach answer.
CREATE TABLE IF NOT EXISTS escalations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  lesson_id BIGINT UNSIGNED NOT NULL,
  lesson_version_id BIGINT UNSIGNED NULL,
  message_id BIGINT UNSIGNED NULL,
  type ENUM('uncovered', 'conflict') NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  status ENUM('open', 'answered', 'closed') NOT NULL DEFAULT 'open',
  reply TEXT NULL,
  replied_by BIGINT UNSIGNED NULL,
  replied_at DATETIME(3) NULL,
  note TEXT NULL,
  closed_by BIGINT UNSIGNED NULL,
  closed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY escalations_message_type (message_id, type),
  KEY escalations_status (status, created_at),
  CONSTRAINT escalations_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT escalations_lesson_fk FOREIGN KEY (lesson_id) REFERENCES lessons (id) ON DELETE CASCADE,
  CONSTRAINT escalations_version_fk FOREIGN KEY (lesson_version_id) REFERENCES lesson_versions (id) ON DELETE SET NULL,
  CONSTRAINT escalations_message_fk FOREIGN KEY (message_id) REFERENCES coach_messages (id) ON DELETE SET NULL,
  CONSTRAINT escalations_replier_fk FOREIGN KEY (replied_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT escalations_closer_fk FOREIGN KEY (closed_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Coach requests used per person and UTC day (AI_DAILY_USER_LIMIT). Checkpoint assessments count here too.
CREATE TABLE IF NOT EXISTS coach_requests (
  user_id BIGINT UNSIGNED NOT NULL,
  day DATE NOT NULL,
  used INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  CONSTRAINT coach_requests_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
