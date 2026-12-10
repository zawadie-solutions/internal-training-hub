-- AI cost and the monthly budget (plan 2026-12-10, C6; FR-ADM-03). Safe to run again.
-- The estimated cost of each call in US dollars, from the prices set when it was logged. Rows logged before this
-- column existed stay NULL and are estimated with the current prices.
SET @m012 = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'ai_usage' AND column_name = 'cost_usd') = 0, 'ALTER TABLE ai_usage ADD COLUMN cost_usd DECIMAL(12,6) NULL AFTER tokens_out', 'DO 0');
PREPARE m012 FROM @m012;
EXECUTE m012;
DEALLOCATE PREPARE m012;

-- One row per budget email level (80 or 100) and UTC month: the key makes each email go out once, however many
-- calls cross the line at the same time.
CREATE TABLE IF NOT EXISTS ai_budget_alerts (
  month CHAR(7) NOT NULL,
  level TINYINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (month, level)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
