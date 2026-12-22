-- Last good copy of each page read from the school's site.
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Taipei date (YYYY-MM-DD) of the last delivered notification.
ALTER TABLE subscriptions ADD COLUMN last_sent_on TEXT;
