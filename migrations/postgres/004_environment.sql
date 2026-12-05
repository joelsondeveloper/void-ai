-- Which deployment this database belongs to (src/storage/deploy.ts): production and previews never share one.
CREATE TABLE void_environment (
  id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL, identity TEXT NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
