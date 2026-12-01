-- Notetion M1-M9 remaining tables

-- FTS5 virtual table for full-text search (unicode61 tokenizer, CJK character-by-character)
CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  content,
  content='notes',
  content_rowid='rowid',
  tokenize='unicode61'
);

-- Triggers to keep FTS5 in sync with notes table
CREATE TRIGGER IF NOT EXISTS notes_fts_insert
AFTER INSERT ON notes
BEGIN
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_delete
AFTER DELETE ON notes
BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_update
AFTER UPDATE ON notes
BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;

-- Embeddings for semantic search (per-account vectors)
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

-- Wiki-links between notes
CREATE TABLE wiki_links (
  id TEXT PRIMARY KEY,
  source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  link_type TEXT NOT NULL DEFAULT 'wiki',  -- 'wiki' | 'markdown'
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_wiki_links_source ON wiki_links(source_note_id);
CREATE INDEX idx_wiki_links_target ON wiki_links(target_note_id);

-- Public shares (Notetion M5)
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

-- API keys (Notetion M6/M7)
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

-- OAuth 2.1 / OIDC (Notetion M7)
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

-- Off-site backups (Notetion M8)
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

-- Cron job metadata
CREATE TABLE cron_jobs (
  name TEXT PRIMARY KEY,
  last_run_at INTEGER,
  last_status TEXT,
  last_error TEXT
);

-- Sync state for multi-device (Notetion M3/M4)
CREATE TABLE sync_state (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- Recents for command palette
CREATE TABLE recents (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  accessed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, note_id)
);
CREATE INDEX idx_recents_account ON recents(account_id, accessed_at DESC);