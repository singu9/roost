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

CREATE TABLE files (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  note_id TEXT,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'attachment',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_files_account ON files(account_id, created_at DESC);
CREATE INDEX idx_files_note ON files(note_id);

CREATE TABLE file_chunks (
  file_id TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  data    BLOB    NOT NULL,
  PRIMARY KEY (file_id, seq)
);
