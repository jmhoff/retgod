-- Recipes as a series of versions (each the whole recipe as JSON, see shared/recipe.ts),
-- the raw import source, tags per collection and the full-text search index.

CREATE TABLE recipes (
  id                TEXT PRIMARY KEY,
  collection_id     TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  -- Copied from the newest version for lists and search results.
  title             TEXT NOT NULL,
  current_version   INTEGER NOT NULL DEFAULT 1,
  -- Kept by the app (no foreign key: recipe_photos points back here).
  primary_photo_id  TEXT,
  -- Set on copies shared to another collection (phase 2).
  origin_recipe_id  TEXT,
  origin_version_id TEXT,
  created_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_recipes_collection ON recipes(collection_id, updated_at);

CREATE TABLE recipe_versions (
  id         TEXT PRIMARY KEY,
  recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  data       TEXT NOT NULL,
  -- How the version came about; prompt holds the user's words for 'prompt'.
  kind       TEXT NOT NULL CHECK (kind IN ('import', 'manual', 'prompt', 'restore')),
  prompt     TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (recipe_id, version)
);

-- The raw text an import was made from, so nothing is ever lost.
CREATE TABLE recipe_sources (
  recipe_id  TEXT PRIMARY KEY REFERENCES recipes(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('text', 'url')),
  url        TEXT,
  raw_text   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE tags (
  id            TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  name          TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (collection_id, name)
);

CREATE TABLE recipe_tags (
  recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (recipe_id, tag_id)
);
CREATE INDEX idx_recipe_tags_tag ON recipe_tags(tag_id);

-- Search index, kept up to date by the app on every version and tag change.
-- rowid = recipes.rowid. remove_diacritics: "creme" finds "crème".
CREATE VIRTUAL TABLE recipes_fts USING fts5(
  title, ingredients, steps, notes, tags,
  tokenize = 'unicode61 remove_diacritics 2'
);
