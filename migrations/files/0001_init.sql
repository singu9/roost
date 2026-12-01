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

CREATE TABLE chunks (
  node_id INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  data    BLOB    NOT NULL,
  PRIMARY KEY (node_id, seq)
);
