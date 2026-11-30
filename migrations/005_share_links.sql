-- Read-only share links for one recipe (/d/<token>). Only the token's hash is stored, so a
-- link cannot be shown again: making a new one withdraws the old.
CREATE TABLE share_links (
  id         TEXT PRIMARY KEY,
  recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  revoked_at TEXT
);
CREATE INDEX idx_share_links_recipe ON share_links(recipe_id);
