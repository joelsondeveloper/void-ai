-- State of the web API that must survive from one serverless request to the next (src/web/state.ts).

-- The running turn of each session. It is believed while lease_until is in the future.
CREATE TABLE web_turns (
  session_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, execution_id TEXT, request TEXT, draft TEXT, speech TEXT,
  owner TEXT NOT NULL, pid BIGINT, lease_until BIGINT NOT NULL, control TEXT
);
CREATE TABLE web_revisions (session_id TEXT PRIMARY KEY, revision BIGINT NOT NULL);
CREATE TABLE web_notices (rowid BIGSERIAL, id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX web_notices_session ON web_notices (session_id, rowid);
CREATE TABLE web_ui (session_id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE web_stitches (key TEXT PRIMARY KEY, ids TEXT NOT NULL, updated_at BIGINT NOT NULL);
CREATE TABLE web_voice (token TEXT PRIMARY KEY, created_at BIGINT NOT NULL, superseded INTEGER NOT NULL DEFAULT 0);
