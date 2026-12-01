-- Fix schema issues identified in integration
-- 1. Add parent_path column to nodes table
-- 2. Fix root folder handling
-- 3. Create admin account properly for WebDAV

-- Add parent_path column to nodes table
ALTER TABLE nodes ADD COLUMN parent_path TEXT NOT NULL DEFAULT '';

-- Update existing nodes with computed parent_path
UPDATE nodes SET parent_path = CASE 
    WHEN path = '/' THEN ''
    ELSE substr(path, 1, length(path) - length(name) - 1)
END;

-- Create index for parent_path lookups
CREATE INDEX IF NOT EXISTS idx_nodes_account_parent_path ON nodes(account_id, parent_path);

-- Fix the nodes_compat view to use the new column
DROP VIEW IF EXISTS nodes_compat;
CREATE VIEW nodes_compat AS
SELECT
  id,
  path,
  parent_path,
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

-- Ensure root folder exists in folders table (parent_id IS NULL, path = '/')
-- This should be handled by application code, but we can add a trigger
CREATE TRIGGER IF NOT EXISTS ensure_root_folder
AFTER INSERT ON accounts
BEGIN
  INSERT OR IGNORE INTO folders (id, account_id, parent_id, name, path, is_dav, created_at, updated_at)
  VALUES (
    lower(hex(randomblob(16))),
    NEW.id,
    NULL,
    '/',
    '/',
    1,
    NEW.created_at,
    NEW.created_at
  );
END;