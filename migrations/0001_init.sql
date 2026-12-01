-- Unified Drive + Notes schema v1 (M0 + d1-driver core)
-- Timestamps are Unix epoch milliseconds (INTEGER).
-- Ids: accounts/notes/folders/tags/settings = TEXT (crypto.randomUUID())
--       nodes/chunks = INTEGER (D1 auto-increment)

-- Accounts & sessions (Notetion)
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

-- Session tokens are stored hashed (SHA-256); raw token only lives in the cookie.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_sessions_account ON sessions(account_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- Unified folders table (Notetion folders + d1-driver directories)
-- is_dav = 1 means this folder is visible in WebDAV; 0 means notes-only
CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,              -- full path from root, e.g. "/notes/projects"
  sort_order REAL NOT NULL DEFAULT 0,
  is_dav INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_folders_account_path ON folders(account_id, path);
CREATE INDEX idx_folders_account_parent ON folders(account_id, parent_id, sort_order);

-- Nodes: files and folders for WebDAV/d1-drive (account-scoped)
-- Each file/folder in the drive maps to a node; folders also exist in `folders` table
CREATE TABLE nodes (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  path TEXT NOT NULL,              -- full path, e.g. "/notes/projects/readme.md"
  name TEXT NOT NULL,              -- basename
  is_folder INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_nodes_account_path ON nodes(account_id, path);
CREATE INDEX idx_nodes_account_folder ON nodes(account_id, folder_id);

-- Chunks: file payloads split into 512 KiB BLOB rows (d1-driver)
CREATE TABLE chunks (
  node_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (node_id, seq)
);

-- Notes (Notetion): soft-delete (trash) + purge deadline; `version` drives optimistic concurrency
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  favorite INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  purge_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_notes_account ON notes(account_id, deleted_at, updated_at DESC);
CREATE INDEX idx_notes_folder ON notes(account_id, folder_id);

-- Version history snapshots (written on content-changing updates)
CREATE TABLE note_versions (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'edit',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_note_versions_note ON note_versions(note_id, version DESC);

-- Tags (extraction from note bodies)
CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, name)
);
CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag_id);

-- Per-account key/value settings (locale, theme, accent, ...)
CREATE TABLE settings (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- Files/attachments (Notetion M1) — stored in D1 chunks now, not KV
CREATE TABLE files (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,  -- link to drive node if synced
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'attachment',  -- 'attachment' | 'inline'
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_files_account ON files(account_id, created_at DESC);
CREATE INDEX idx_files_note ON files(note_id);