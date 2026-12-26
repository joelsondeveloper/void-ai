-- The secretary (src/secretary, docs/research/secretary.md): reminders, tasks, the user's hours and the notices that
-- are spoken once. Times are epoch ms; days are "YYYY-MM-DD" in the user's zone; minutes count from its midnight.

CREATE TABLE secretary_reminders (
  id TEXT PRIMARY KEY, text TEXT NOT NULL, at BIGINT NOT NULL, rule TEXT, zone TEXT NOT NULL, important INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, session_id TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
CREATE INDEX secretary_reminders_status ON secretary_reminders (status);

CREATE TABLE secretary_tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, due_day TEXT, priority_day TEXT, status TEXT NOT NULL,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);

-- kind: week, day (a null start is a day off), sleepweek, sleepday. key: the weekday (0 is Sunday) or the day.
CREATE TABLE secretary_schedule (
  kind TEXT NOT NULL, key TEXT NOT NULL, start_minute INTEGER, end_minute INTEGER, PRIMARY KEY (kind, key)
);

-- One row for each notice. Whoever changes "pending" to "claimed" speaks; the others find nothing to change.
CREATE TABLE secretary_deliveries (
  key TEXT PRIMARY KEY, kind TEXT NOT NULL, subject_id TEXT NOT NULL, occurrence BIGINT NOT NULL, attempt INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0, due_at BIGINT NOT NULL, status TEXT NOT NULL, device_id TEXT, claim_token TEXT, lease_until BIGINT,
  manner TEXT, spoken_at BIGINT, answer TEXT, answered_at BIGINT, created_at BIGINT NOT NULL
);
CREATE INDEX secretary_deliveries_due ON secretary_deliveries (status, due_at);
CREATE INDEX secretary_deliveries_token ON secretary_deliveries (claim_token);
CREATE INDEX secretary_deliveries_subject ON secretary_deliveries (subject_id);

CREATE TABLE secretary_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
