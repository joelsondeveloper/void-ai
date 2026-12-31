-- The secretary on the devices (docs/research/secretary.md, phase 4A): whether the app of this device gives notices by
-- itself, as its "hello" says. An older app gets no signal about them and does not count as a phone that rings.
ALTER TABLE desktop_devices ADD COLUMN IF NOT EXISTS secretary INTEGER NOT NULL DEFAULT 0;
