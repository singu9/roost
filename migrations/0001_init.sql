-- Roost schema (single migration)
-- One D1 database (roost-db). Apply with:
--   npx wrangler d1 migrations apply roost-db --local    (dev)
--   npx wrangler d1 migrations apply roost-db --remote   (production)
-- The root folder ('/') is created by the app (ensureRootFolder).

-- accounts
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

-- sessions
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

-- folders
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

-- nodes
CREATE TABLE nodes (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  path TEXT NOT NULL,              -- full path, e.g. "/notes/projects/readme.md"
  parent_path TEXT NOT NULL DEFAULT '', -- e.g. "/notes/projects"
  name TEXT NOT NULL,              -- basename
  is_folder INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_nodes_account_path ON nodes(account_id, path);
CREATE INDEX idx_nodes_account_folder ON nodes(account_id, folder_id);
CREATE INDEX idx_nodes_account_parent_path ON nodes(account_id, parent_path);

-- chunks
CREATE TABLE chunks (
  node_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (node_id, seq)
);

-- notes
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

-- note_versions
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

-- tags
CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, name)
);

-- note_tags
CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag_id);

-- settings
CREATE TABLE settings (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- files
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

-- notes_fts
CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  content,
  content='notes',
  content_rowid='rowid',
  tokenize='unicode61'
);

-- embeddings
CREATE TABLE embeddings (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  vector BLOB NOT NULL,  -- serialized Float32Array
  dimensions INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, note_id, model)
);
CREATE INDEX idx_embeddings_account ON embeddings(account_id);
CREATE INDEX idx_embeddings_note ON embeddings(note_id);

-- wiki_links
CREATE TABLE wiki_links (
  id TEXT PRIMARY KEY,
  source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  link_type TEXT NOT NULL DEFAULT 'wiki',  -- 'wiki' | 'markdown'
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_wiki_links_source ON wiki_links(source_note_id);
CREATE INDEX idx_wiki_links_target ON wiki_links(target_note_id);

-- shares
CREATE TABLE shares (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  password_hash TEXT,  -- optional, SHA-256
  allow_indexing INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,  -- null = never
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_shares_account ON shares(account_id);
CREATE INDEX idx_shares_slug ON shares(slug);

-- api_keys
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,  -- SHA-256 of raw key
  prefix TEXT NOT NULL,  -- first 8 chars for display
  scopes TEXT NOT NULL DEFAULT 'read,write',  -- comma-separated
  last_used_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_api_keys_account ON api_keys(account_id);

-- oauth_clients
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL UNIQUE,
  client_secret_hash TEXT NOT NULL,  -- SHA-256
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,  -- JSON array
  scopes TEXT NOT NULL DEFAULT 'read,write',
  grant_types TEXT NOT NULL DEFAULT 'authorization_code,refresh_token',
  response_types TEXT NOT NULL DEFAULT 'code',
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_oauth_clients_account ON oauth_clients(account_id);

-- oauth_auth_codes
CREATE TABLE oauth_auth_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,  -- SHA-256
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scopes TEXT NOT NULL,
  code_challenge TEXT,
  code_challenge_method TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_oauth_auth_codes_client ON oauth_auth_codes(client_id);
CREATE INDEX idx_oauth_auth_codes_expires ON oauth_auth_codes(expires_at);

-- oauth_tokens
CREATE TABLE oauth_tokens (
  id TEXT PRIMARY KEY,
  access_token_hash TEXT NOT NULL UNIQUE,  -- SHA-256
  refresh_token_hash TEXT UNIQUE,  -- SHA-256
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scopes TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_oauth_tokens_client ON oauth_tokens(client_id);
CREATE INDEX idx_oauth_tokens_account ON oauth_tokens(account_id);
CREATE INDEX idx_oauth_tokens_access_expires ON oauth_tokens(access_expires_at);

-- backup_configs
CREATE TABLE backup_configs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,  -- 'r2' | 's3' | 'gcs' | 'azure' | 'webdav'
  config_encrypted TEXT NOT NULL,  -- AES-GCM encrypted JSON with BACKUP_ENCRYPTION_KEY
  schedule_cron TEXT,  -- null = manual only
  last_run_at INTEGER,
  last_status TEXT,  -- 'success' | 'failed' | 'running'
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_backup_configs_account ON backup_configs(account_id);

-- backup_runs
CREATE TABLE backup_runs (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES backup_configs(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL,  -- 'running' | 'success' | 'failed'
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  bytes_uploaded INTEGER DEFAULT 0,
  files_count INTEGER DEFAULT 0,
  error TEXT,
  manifest_json TEXT  -- JSON of backed up files
);
CREATE INDEX idx_backup_runs_config ON backup_runs(config_id, started_at DESC);

-- cron_jobs
CREATE TABLE cron_jobs (
  name TEXT PRIMARY KEY,
  last_run_at INTEGER,
  last_status TEXT,
  last_error TEXT
);

-- sync_state
CREATE TABLE sync_state (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- recents
CREATE TABLE recents (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  accessed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, note_id)
);
CREATE INDEX idx_recents_account ON recents(account_id, accessed_at DESC);

-- Full-text search sync
CREATE TRIGGER notes_fts_insert
AFTER INSERT ON notes
BEGIN
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;

CREATE TRIGGER notes_fts_delete
AFTER DELETE ON notes
BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
END;

CREATE TRIGGER notes_fts_update
AFTER UPDATE ON notes
BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;
