-- Passkeys, open sessions and the access log (src/web/auth.ts, docs/research/passkeys.md). Times are epoch ms.
-- password_tag names the password in force: changing it leaves the passkeys and sessions of the old one without effect.

-- One row per passkey. public_key lets nobody in: only the device holds the private one.
CREATE TABLE web_auth_passkeys (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter BIGINT NOT NULL, transports TEXT NOT NULL,
  name TEXT NOT NULL, synced INTEGER NOT NULL, password_tag TEXT NOT NULL, created_at BIGINT NOT NULL, last_used_at BIGINT
);
-- Challenges given out and not used yet (only their hash). Each is taken once, within minutes.
CREATE TABLE web_auth_challenges (
  hash TEXT PRIMARY KEY, purpose TEXT NOT NULL, session_id TEXT, address TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX web_auth_challenges_created ON web_auth_challenges (created_at);
-- Open sessions. A cookie whose row is gone is worth nothing.
CREATE TABLE web_auth_sessions (
  rowid BIGSERIAL, id TEXT PRIMARY KEY, method TEXT NOT NULL, passkey_id TEXT, device TEXT NOT NULL,
  password_tag TEXT NOT NULL, created_at BIGINT NOT NULL, last_seen_at BIGINT NOT NULL, expires_at BIGINT NOT NULL
);
-- Who came in, who was refused, and what changed. Never a password, a challenge, a signature, a cookie or an address:
-- network is a digest made with the server's secret.
CREATE TABLE web_auth_log (
  rowid BIGSERIAL, at BIGINT NOT NULL, event TEXT NOT NULL, method TEXT, passkey TEXT, device TEXT NOT NULL, network TEXT NOT NULL
);
CREATE INDEX web_auth_log_at ON web_auth_log (at);
