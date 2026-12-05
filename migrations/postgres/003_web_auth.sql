-- Login of the single user (src/web/auth.ts).

-- Sign-in attempts per address (a digest of it). Past a few, the address waits until blocked_until.
CREATE TABLE web_auth_attempts (
  address TEXT PRIMARY KEY, failures INTEGER NOT NULL, blocked_until BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
-- Sessions signed out before their cookie expired.
CREATE TABLE web_auth_revoked (id TEXT PRIMARY KEY, expires_at BIGINT NOT NULL);
