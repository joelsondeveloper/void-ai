-- Spotify by the Web API (src/desktop/spotifyApi.ts): its switch, the refresh token sealed with VOID_SPOTIFY_TOKEN_KEY
-- (AES-256-GCM; never in plain text, never logged) and the one-time OAuth state, kept only as a digest.
CREATE TABLE desktop_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at BIGINT NOT NULL);
