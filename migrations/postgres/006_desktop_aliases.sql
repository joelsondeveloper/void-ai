-- DesktopAgent, stage 2: the user's aliases, folder names registered on the Link, and confirmations (src/desktop).

-- "chama o Visual Studio Code de editor": alias (folded) → app name as said.
CREATE TABLE desktop_aliases (alias TEXT PRIMARY KEY, target TEXT NOT NULL, created_at BIGINT NOT NULL);
-- Names of folders registered on a Link (the paths stay on the PC).
CREATE TABLE desktop_folders (name TEXT PRIMARY KEY, device_id TEXT NOT NULL, created_at BIGINT NOT NULL);
-- An action of risk "confirma" waits in status 'awaiting' until the user says "sim" before confirm_until.
ALTER TABLE desktop_actions ADD COLUMN confirm_until BIGINT;
