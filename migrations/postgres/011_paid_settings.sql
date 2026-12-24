-- Paid-model quotas (src/models/paidBudget.ts): the caps of the 5-hour window and of the week, and the switch, as the
-- panel saved them. No row: the defaults of the environment.
CREATE TABLE IF NOT EXISTS paid_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, session_usd DOUBLE PRECISION NOT NULL,
  week_usd DOUBLE PRECISION NOT NULL, updated_at BIGINT NOT NULL
);
