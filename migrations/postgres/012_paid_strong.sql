-- The switch in Avançado that puts the stronger model on the free conversation (src/models/paidBudget.ts). Off by default.
ALTER TABLE paid_settings ADD COLUMN strong INTEGER NOT NULL DEFAULT 0;
