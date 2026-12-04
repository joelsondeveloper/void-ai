-- VOID on Postgres: the same tables as the local SQLite file. Every table has a rowid, so "insertion order" reads the
-- same in both. Times kept as numbers are epoch milliseconds.

CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

-- Conversation
CREATE TABLE conversation_turns (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, session_id TEXT NOT NULL, execution_id TEXT UNIQUE,
  request TEXT NOT NULL, response TEXT, failure TEXT, model TEXT, ui INTEGER NOT NULL DEFAULT 0, introduction TEXT, tone TEXT
);
CREATE INDEX conversation_session ON conversation_turns (session_id, rowid);
CREATE TABLE conversation_sessions (rowid BIGSERIAL, id TEXT PRIMARY KEY);

-- Execution checkpoints. A run owns its row while lease_until is in the future (several instances run at once).
CREATE TABLE executions (id TEXT PRIMARY KEY, json TEXT NOT NULL, hash TEXT NOT NULL, owner TEXT, lease_until BIGINT);

-- The user's memory, searched two ways: Portuguese full text without accents, and word prefixes (as FTS5 does).
CREATE TEXT SEARCH CONFIGURATION void_pt (COPY = pg_catalog.portuguese);
ALTER TEXT SEARCH CONFIGURATION void_pt ALTER MAPPING FOR hword, hword_part, word WITH public.unaccent, pg_catalog.portuguese_stem;
CREATE TEXT SEARCH CONFIGURATION void_plain (COPY = pg_catalog.simple);
ALTER TEXT SEARCH CONFIGURATION void_plain ALTER MAPPING FOR hword, hword_part, word WITH public.unaccent, pg_catalog.simple;

CREATE TABLE memory_records (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('profile', 'fact', 'summary')),
  text TEXT NOT NULL, normalized TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  source_turn_id TEXT, session_id TEXT, origin TEXT NOT NULL DEFAULT 'explicit', topic TEXT
);
CREATE INDEX memory_records_kind ON memory_records (kind, updated_at);
CREATE UNIQUE INDEX memory_records_topic ON memory_records (topic) WHERE topic IS NOT NULL;
CREATE INDEX memory_records_portuguese ON memory_records USING gin (to_tsvector('void_pt'::regconfig, text));
CREATE INDEX memory_records_words ON memory_records USING gin (to_tsvector('void_plain'::regconfig, text));
CREATE TABLE memory_summary_marks (session_id TEXT PRIMARY KEY, turns INTEGER NOT NULL CHECK (turns >= 0), updated_at TEXT NOT NULL);

-- Research vault
CREATE TABLE research_notes (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, session_id TEXT, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0, query TEXT NOT NULL, normalized_query TEXT NOT NULL, freshness TEXT NOT NULL,
  summary TEXT NOT NULL, details TEXT NOT NULL, sources TEXT NOT NULL, events TEXT NOT NULL,
  source_count INTEGER NOT NULL, bytes BIGINT NOT NULL
);
CREATE INDEX research_notes_created ON research_notes (created_at);
CREATE INDEX research_notes_session ON research_notes (session_id, created_at);
CREATE INDEX research_notes_query ON research_notes (normalized_query, created_at);
CREATE TABLE research_pages (
  rowid BIGSERIAL, note_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, fetched_at BIGINT NOT NULL,
  PRIMARY KEY (note_id, url)
);
CREATE TABLE research_turns (turn_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, note_id TEXT NOT NULL);
CREATE INDEX research_turns_session ON research_turns (session_id);

-- Usage, quotas and reservations
CREATE TABLE provider_usage (rowid BIGSERIAL, at BIGINT NOT NULL, failed INTEGER NOT NULL, input BIGINT, output BIGINT, reasoning BIGINT);
CREATE INDEX provider_usage_at ON provider_usage (at);
CREATE TABLE provider_attempts (
  id BIGSERIAL PRIMARY KEY, at BIGINT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, outcome TEXT NOT NULL,
  http INTEGER, api_code INTEGER, input BIGINT, output BIGINT, characters BIGINT, credits DOUBLE PRECISION,
  usd DOUBLE PRECISION, limit_kind TEXT, retry_at BIGINT, limit_evidence TEXT
);
CREATE INDEX provider_attempts_provider_at ON provider_attempts (provider, at);
CREATE TABLE paid_calls (
  rowid BIGSERIAL, at BIGINT NOT NULL, turn_id TEXT, role TEXT NOT NULL, model TEXT NOT NULL,
  cost_usd DOUBLE PRECISION NOT NULL, input_tokens BIGINT, output_tokens BIGINT, cached_tokens BIGINT
);
CREATE INDEX paid_calls_at ON paid_calls (at);
CREATE TABLE paid_windows (
  kind TEXT PRIMARY KEY, started_at BIGINT NOT NULL, budget_usd DOUBLE PRECISION NOT NULL,
  basis_limit DOUBLE PRECISION, basis_remaining DOUBLE PRECISION, notified INTEGER NOT NULL DEFAULT 0
);

-- Generated interfaces
CREATE TABLE ui_components (
  id TEXT NOT NULL, version INTEGER NOT NULL, session_id TEXT NOT NULL, title TEXT NOT NULL, lookup_key TEXT,
  artifact TEXT NOT NULL, digest TEXT NOT NULL, permission TEXT NOT NULL, task_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE INDEX ui_components_session ON ui_components (session_id, created_at DESC);
CREATE TABLE ui_agent_tasks (
  task_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, parent_task_id TEXT, caller TEXT NOT NULL, agent_id TEXT NOT NULL,
  capability TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, failure_category TEXT
);
