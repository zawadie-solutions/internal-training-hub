-- What a person has watched, keyed by the Mux asset so that versions sharing a video share progress (G3).
CREATE TABLE IF NOT EXISTS video_progress (
  user_id BIGINT UNSIGNED NOT NULL,
  mux_asset_id VARCHAR(100) NOT NULL,
  watched_ranges MEDIUMTEXT NOT NULL,
  last_position DECIMAL(10,3) NOT NULL DEFAULT 0,
  percent TINYINT UNSIGNED NOT NULL DEFAULT 0,
  reported_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, mux_asset_id),
  CONSTRAINT video_progress_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- SOPs a person has marked as read, keyed by the stored file so that copies of it count too (G4).
CREATE TABLE IF NOT EXISTS material_reads (
  user_id BIGINT UNSIGNED NOT NULL,
  stored_name VARCHAR(64) NOT NULL,
  read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, stored_name),
  CONSTRAINT material_reads_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Completions. No foreign key to the version: deleting an old version never un-completes a lesson (G4).
CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id BIGINT UNSIGNED NOT NULL,
  lesson_id BIGINT UNSIGNED NOT NULL,
  lesson_version_id BIGINT UNSIGNED NOT NULL,
  completed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, lesson_version_id),
  KEY lesson_progress_lesson (user_id, lesson_id),
  CONSTRAINT lesson_progress_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT lesson_progress_lesson_fk FOREIGN KEY (lesson_id) REFERENCES lessons (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
