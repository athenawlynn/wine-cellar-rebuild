CREATE TABLE IF NOT EXISTS cellar_store (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cellar_photos (
  key TEXT PRIMARY KEY,
  content_type TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cellar_photo_chunks (
  photo_key TEXT NOT NULL REFERENCES cellar_photos(key) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (photo_key, position)
);
