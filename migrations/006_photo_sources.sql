-- Recipes can now come from photos (a cookbook page, a handwritten card). The photos are kept
-- in R2 under sources/<recipe id>/<n> and the AI's word-for-word transcription in raw_text.
-- SQLite cannot change a CHECK constraint, so the table is rebuilt (nothing points to it).
CREATE TABLE recipe_sources_new (
  recipe_id   TEXT PRIMARY KEY REFERENCES recipes(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'url', 'photo')),
  url         TEXT,
  raw_text    TEXT NOT NULL,
  image_count INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO recipe_sources_new (recipe_id, kind, url, raw_text, created_at)
  SELECT recipe_id, kind, url, raw_text, created_at FROM recipe_sources;
DROP TABLE recipe_sources;
ALTER TABLE recipe_sources_new RENAME TO recipe_sources;
