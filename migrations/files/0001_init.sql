-- roost-files schema (binding FILES_DB)
-- The file drive, same design as d1-driver: every file and folder is a row in
-- `nodes` keyed by its full path; the root '/' is implicit (no row).
-- Apply with:
--   npx wrangler d1 migrations apply roost-files --local    (dev)
--   npx wrangler d1 migrations apply roost-files --remote   (production)

CREATE TABLE nodes (
  id          INTEGER PRIMARY KEY,
  path        TEXT    NOT NULL UNIQUE,
  parent_path TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  is_folder   INTEGER NOT NULL DEFAULT 0,
  size        INTEGER NOT NULL DEFAULT 0,
  mime        TEXT    NOT NULL DEFAULT 'application/octet-stream',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX idx_nodes_parent ON nodes(parent_path);
CREATE INDEX idx_nodes_folder ON nodes(is_folder);

-- File payloads are split into fixed-size BLOB chunks so each row stays far
-- below D1 per-value limits.
CREATE TABLE chunks (
  node_id INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  data    BLOB    NOT NULL,
  PRIMARY KEY (node_id, seq)
);
