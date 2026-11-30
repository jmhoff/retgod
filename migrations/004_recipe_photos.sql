-- Photos per recipe. Files live in the private R2 bucket under photos/<id>/large and
-- photos/<id>/thumb; they are only ever served by the Worker after an access check.
CREATE TABLE recipe_photos (
  id           TEXT PRIMARY KEY,
  recipe_id    TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL DEFAULT 0,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg')),
  width        INTEGER NOT NULL,
  height       INTEGER NOT NULL,
  created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_recipe_photos_recipe ON recipe_photos(recipe_id, position);
