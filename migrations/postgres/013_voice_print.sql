-- The owner's voiceprint shared between the person's devices (src/web/owner-vault.ts, docs/research/voice-owner.md).
-- Only what the devices sealed: the server has neither the key nor the pairing code. Times are epoch ms.
CREATE TABLE voice_print (
  id INTEGER PRIMARY KEY CHECK (id = 1), group_id TEXT NOT NULL, generation BIGINT NOT NULL, erased_generation BIGINT NOT NULL,
  format TEXT, iv TEXT, data TEXT, consent TEXT NOT NULL, consented_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
-- The sealed group key for one new device: taken once, within minutes.
CREATE TABLE voice_print_invites (
  id TEXT PRIMARY KEY, group_id TEXT NOT NULL, iv TEXT NOT NULL, data TEXT NOT NULL, expires_at BIGINT NOT NULL
);
-- Who holds a copy, and up to which generation it answered: an erasure is confirmed device by device.
CREATE TABLE voice_print_devices (
  id TEXT PRIMARY KEY, group_id TEXT NOT NULL, label TEXT NOT NULL, generation BIGINT NOT NULL, seen_at BIGINT NOT NULL
);
