-- Rows that exist only to be locked (INSERT ... ON DUPLICATE KEY UPDATE), so that some changes take turns. Nothing references them.
CREATE TABLE IF NOT EXISTS app_locks (
  name VARCHAR(60) NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Changes that can take a team's lead away (server/services/handover.js).
INSERT IGNORE INTO app_locks (name) VALUES ('team_leads');
