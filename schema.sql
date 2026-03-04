-- GSMarena Cache Schema for Cloudflare D1
-- Run: wrangler d1 execute gsmarena-cache --file=./schema.sql

CREATE TABLE IF NOT EXISTS cache (
  key         TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cache_expires_at ON cache(expires_at);

-- Optional: log scraper errors for debugging
CREATE TABLE IF NOT EXISTS error_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  message     TEXT NOT NULL,
  context     TEXT,
  stack       TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);