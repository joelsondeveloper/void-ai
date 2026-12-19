-- DesktopAgent and Void Link (src/desktop/DesktopStore.ts, docs/research/desktop-agent.md). Times are epoch ms.

-- Paired devices. Only the SHA-256 of the device token is kept; channel is the random name of its push channel.
CREATE TABLE desktop_devices (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, capabilities TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE, channel TEXT NOT NULL UNIQUE, created_at BIGINT NOT NULL, last_seen_at BIGINT,
  mode TEXT, paused INTEGER NOT NULL DEFAULT 0, link_paused INTEGER NOT NULL DEFAULT 0, revoked_at BIGINT,
  rate_window BIGINT NOT NULL DEFAULT 0, rate_count INTEGER NOT NULL DEFAULT 0
);
-- One-time pairing codes (only their hash), valid for 5 minutes. Failed attempts count against every open code.
CREATE TABLE desktop_pairing (
  code_hash TEXT PRIMARY KEY, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, failures INTEGER NOT NULL DEFAULT 0
);
-- The action queue. An action not claimed before expires_at never runs.
CREATE TABLE desktop_actions (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, device_id TEXT NOT NULL, name TEXT NOT NULL, params TEXT NOT NULL,
  risk TEXT NOT NULL, status TEXT NOT NULL, session_id TEXT, turn_id TEXT, created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL, claimed_at BIGINT, finished_at BIGINT, result TEXT
);
CREATE INDEX desktop_actions_queue ON desktop_actions (device_id, status, rowid);
-- Routines created by voice (stage 4): ordered steps, each one a catalog action.
CREATE TABLE desktop_routines (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, aliases TEXT NOT NULL, steps TEXT NOT NULL,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
-- What was asked, confirmed, run or refused. Never clipboard contents or screenshots.
CREATE TABLE desktop_log (
  rowid BIGSERIAL, at BIGINT NOT NULL, device_id TEXT, action_id TEXT, event TEXT NOT NULL, name TEXT, detail TEXT
);
CREATE INDEX desktop_log_at ON desktop_log (at);
