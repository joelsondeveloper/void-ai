-- DesktopAgent, stage 4: links of the user's own saved under a name, and questions waiting for "sim" (src/desktop).

-- "salva a playlist foco com o link …": name (folded) → spotify: URI. Only what the user typed; never sent to a model.
CREATE TABLE desktop_links (name TEXT PRIMARY KEY, uri TEXT NOT NULL, created_at BIGINT NOT NULL);
-- One open question per session: save a routine, delete it, or go on with a step that asks first.
CREATE TABLE desktop_pending (
  session_id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL
);
