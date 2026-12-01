-- Fix issues from 0002: drop ensure_parent_folder trigger and sync_folder_to_folders trigger
-- The ensure_parent_folder trigger was creating stray folders per file using the file's name/path
-- sync_folder_to_folders is unused

DROP TRIGGER IF EXISTS ensure_parent_folder;
DROP TRIGGER IF EXISTS sync_folder_to_folders;