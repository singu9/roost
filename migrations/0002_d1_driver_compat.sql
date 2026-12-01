-- Compatibility layer for d1-driver API (single-user mode)
-- Provides views that mimic the original d1-driver schema without account_id

-- View: nodes_compat - mimics original `nodes` table for single-user WebDAV access
-- When AUTH_USER/AUTH_PASSWORD is set but no account system is used,
-- the WebDAV layer can query this view.
CREATE VIEW IF NOT EXISTS nodes_compat AS
SELECT
  id,
  path,
  CASE WHEN path = '/' THEN '' ELSE substr(path, 1, length(path) - length(name) - 1) END as parent_path,
  name,
  is_folder,
  size,
  mime,
  created_at,
  updated_at
FROM nodes
WHERE account_id = (
  SELECT id FROM accounts WHERE username = (SELECT value FROM settings WHERE account_id = accounts.id AND key = 'd1_drive_account' LIMIT 1)
  LIMIT 1
);

-- View: chunks_compat - mimics original `chunks` table
CREATE VIEW IF NOT EXISTS chunks_compat AS
SELECT c.node_id, c.seq, c.data
FROM chunks c
JOIN nodes n ON c.node_id = n.id
WHERE n.account_id = (
  SELECT id FROM accounts WHERE username = (SELECT value FROM settings WHERE account_id = accounts.id AND key = 'd1_drive_account' LIMIT 1)
  LIMIT 1
);

-- Trigger: when a folder is created in nodes, ensure folders table has entry
CREATE TRIGGER IF NOT EXISTS sync_folder_to_folders
AFTER INSERT ON nodes
WHEN NEW.is_folder = 1 AND NEW.folder_id IS NULL
BEGIN
  INSERT OR IGNORE INTO folders (id, account_id, parent_id, name, path, is_dav, created_at, updated_at)
  VALUES (
    NEW.id,  -- reuse node id as folder id for simplicity
    NEW.account_id,
    (SELECT id FROM folders WHERE path = CASE WHEN NEW.path = '/' THEN '' ELSE substr(NEW.path, 1, length(NEW.path) - length(NEW.name) - 1) END AND account_id = NEW.account_id),
    NEW.name,
    NEW.path,
    1,
    NEW.created_at,
    NEW.updated_at
  );
END;

-- Trigger: when a file node is created, ensure parent folder exists in folders table
CREATE TRIGGER IF NOT EXISTS ensure_parent_folder
AFTER INSERT ON nodes
WHEN NEW.is_folder = 0
BEGIN
  INSERT OR IGNORE INTO folders (id, account_id, parent_id, name, path, is_dav, created_at, updated_at)
  SELECT
    lower(hex(randomblob(16))),
    NEW.account_id,
    f.id,
    NEW.name,
    NEW.path,
    1,
    NEW.created_at,
    NEW.updated_at
  FROM folders f
  WHERE f.path = CASE WHEN NEW.path = '/' THEN '' ELSE substr(NEW.path, 1, length(NEW.path) - length(NEW.name) - 1) END
    AND f.account_id = NEW.account_id;
END;