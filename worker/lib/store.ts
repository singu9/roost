// ─────────────────────────────────────────────────────────────────────────────
// store.ts — notes database (binding DB): folders, notes, versions, tags,
// settings and search. Drive files live in a separate database: see drive.ts.
// ─────────────────────────────────────────────────────────────────────────────

import type { D1Database } from '@cloudflare/workers-types';
import { newId, now, normPath, parentOf, baseName, joinPath, assertName, assertChildPath, guessMime, escapeLike, StoreError } from './util';

// Re-export StoreError for routes
export { StoreError };

// ── Store Class ─────────────────────────────────────────────────────────────
export class Store {
  constructor(
    private db: D1Database,
    private accountId: string
  ) {}

  // ── Folder Operations ────────────────────────────────────────────────────
  async listFolders(parentId?: string | null): Promise<any[]> {
    const sql = parentId
      ? 'SELECT * FROM folders WHERE account_id = ?1 AND parent_id = ?2 ORDER BY sort_order, name'
      : 'SELECT * FROM folders WHERE account_id = ?1 AND parent_id IS NULL ORDER BY sort_order, name';
    const { results } = await this.db.prepare(sql).bind(this.accountId, parentId ?? null).all();
    return results ?? [];
  }

  async getFolderByPath(path: string): Promise<any | null> {
    path = normPath(path);
    return await this.db.prepare(
      'SELECT * FROM folders WHERE account_id = ?1 AND path = ?2'
    ).bind(this.accountId, path).first();
  }

  async getFolderById(id: string): Promise<any | null> {
    return await this.db.prepare(
      'SELECT * FROM folders WHERE account_id = ?1 AND id = ?2'
    ).bind(this.accountId, id).first();
  }

  async createFolder(path: string): Promise<string> {
    path = assertChildPath(path);
    const existing = await this.getFolderByPath(path);
    if (existing) throw new StoreError('Already exists', 409);
    // Top-level folders have no parent row (parent_id NULL)
    const parentPath = parentOf(path);
    const parent = parentPath && parentPath !== '/' ? await this.getFolderByPath(parentPath) : null;
    if (parentPath && parentPath !== '/' && !parent) throw new StoreError('Parent folder not found', 409);
    const id = newId();
    const t = now();
    await this.db.prepare(
      `INSERT INTO folders (id, account_id, parent_id, name, path, sort_order, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7)`
    ).bind(id, this.accountId, parent?.id ?? null, baseName(path), path, t, t).run();
    return id;
  }

  async mkdirp(path: string): Promise<void> {
    path = normPath(path);
    if (path === '/') return;
    const segs = path.split('/').filter(Boolean);
    let cur = '';
    for (const seg of segs) {
      cur += '/' + seg;
      const existing = await this.getFolderByPath(cur);
      if (!existing) await this.createFolder(cur);
    }
  }

  async renameFolder(id: string, newName: string): Promise<void> {
    newName = assertName(newName);
    const folder = await this.getFolderById(id);
    if (!folder) throw new StoreError('Folder not found', 404);
    const newPath = joinPath(parentOf(folder.path)!, newName);
    const existing = await this.getFolderByPath(newPath);
    if (existing) throw new StoreError('Name already exists', 409);
    const t = now();
    // Update folder
    await this.db.prepare(
      `UPDATE folders SET name = ?1, path = ?2, updated_at = ?3 WHERE id = ?4 AND account_id = ?5`
    ).bind(newName, newPath, t, id, this.accountId).run();
    // Update child folders' paths
    await this.updateFolderPathsRecursive(id, newPath, t);
  }

  private async updateFolderPathsRecursive(parentId: string, newParentPath: string, updatedAt: number): Promise<void> {
    const { results: children } = await this.db.prepare(
      'SELECT id, path FROM folders WHERE parent_id = ?1 AND account_id = ?2'
    ).bind(parentId, this.accountId).all<{ id: string; path: string }>();
    for (const child of children ?? []) {
      const newPath = joinPath(newParentPath, baseName(child.path));
      await this.db.prepare(
        'UPDATE folders SET path = ?1, updated_at = ?2 WHERE id = ?3 AND account_id = ?4'
      ).bind(newPath, updatedAt, child.id, this.accountId).run();
      await this.updateFolderPathsRecursive(child.id, newPath, updatedAt);
    }
  }

  async moveFolder(id: string, newParentId: string | null): Promise<void> {
    const folder = await this.getFolderById(id);
    if (!folder) throw new StoreError('Folder not found', 404);
    if (newParentId) {
      const newParent = await this.getFolderById(newParentId);
      if (!newParent) throw new StoreError('Destination folder not found', 404);
      // Check for circular reference
      let checkId: string | null = newParentId;
      while (checkId) {
        if (checkId === id) throw new StoreError('Cannot move folder into itself', 409);
        const p = await this.getFolderById(checkId);
        checkId = p?.parent_id ?? null;
      }
    }
    const newParentPath = newParentId ? (await this.getFolderById(newParentId))!.path : '/';
    const newPath = joinPath(newParentPath, folder.name);
    const existing = await this.getFolderByPath(newPath);
    if (existing) throw new StoreError('Name already exists in destination', 409);
    const t = now();
    await this.db.prepare(
      `UPDATE folders SET parent_id = ?1, path = ?2, updated_at = ?3 WHERE id = ?4 AND account_id = ?5`
    ).bind(newParentId, newPath, t, id, this.accountId).run();
    await this.updateFolderPathsRecursive(id, newPath, t);
  }

  async deleteFolder(id: string, recursive: boolean = false): Promise<void> {
    const folder = await this.getFolderById(id);
    if (!folder) throw new StoreError('Folder not found', 404);
    const { results: children } = await this.db.prepare(
      'SELECT id FROM folders WHERE parent_id = ?1 AND account_id = ?2'
    ).bind(id, this.accountId).all<{ id: string }>();
    if ((children ?? []).length > 0 && !recursive) {
      throw new StoreError('Folder not empty (use recursive=true)', 409);
    }
    // Delete child folders recursively
    for (const child of children ?? []) {
      await this.deleteFolder(child.id, true);
    }
    // Notes in this folder move to the top level (notes.folder_id ON DELETE SET NULL)
    // Delete folder
    await this.db.prepare(
      'DELETE FROM folders WHERE id = ?1 AND account_id = ?2'
    ).bind(id, this.accountId).run();
  }

  // ── Note Operations ──────────────────────────────────────────────────────
  async listNotes(folderId?: string | null, includeDeleted: boolean = false): Promise<any[]> {
    let sql = 'SELECT * FROM notes WHERE account_id = ?1';
    const params: any[] = [this.accountId];
    if (!includeDeleted) sql += ' AND deleted_at IS NULL';
    if (folderId) {
      sql += ' AND folder_id = ?2';
      params.push(folderId);
    } else {
      sql += ' AND (folder_id IS NULL OR folder_id = "")';
    }
    sql += ' ORDER BY pinned DESC, updated_at DESC LIMIT 500';
    const { results } = await this.db.prepare(sql).bind(...params).all();
    return results ?? [];
  }

  async getNote(id: string): Promise<any | null> {
    return await this.db.prepare(
      'SELECT * FROM notes WHERE account_id = ?1 AND id = ?2'
    ).bind(this.accountId, id).first();
  }

  async createNote(data: { folder_id?: string; title?: string; content?: string }): Promise<any> {
    const id = newId();
    const t = now();
    await this.db.prepare(
      `INSERT INTO notes (id, account_id, folder_id, title, content, version, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)`
    ).bind(id, this.accountId, data.folder_id ?? null, data.title ?? '', data.content ?? '', t, t).run();
    return this.getNote(id);
  }

  async updateNote(id: string, data: { title?: string; content?: string; folder_id?: string; favorite?: number; pinned?: number; archived?: number; base_version: number }): Promise<any> {
    const note = await this.getNote(id);
    if (!note) throw new StoreError('Note not found', 404);
    if (note.version !== data.base_version) throw new StoreError('Version conflict', 409);
    const updates: string[] = [];
    const params: any[] = [];
    if (data.title !== undefined) { updates.push('title = ?'); params.push(data.title); }
    if (data.content !== undefined) { updates.push('content = ?'); params.push(data.content); }
    if (data.folder_id !== undefined) { updates.push('folder_id = ?'); params.push(data.folder_id); }
    if (data.favorite !== undefined) { updates.push('favorite = ?'); params.push(data.favorite); }
    if (data.pinned !== undefined) { updates.push('pinned = ?'); params.push(data.pinned); }
    if (data.archived !== undefined) { updates.push('archived = ?'); params.push(data.archived); }
    if (updates.length === 0) return note;
    updates.push('version = version + 1');
    updates.push('updated_at = ?');
    params.push(now());
    params.push(id, this.accountId);
    // Snapshot previous version if content changed
    if (data.content !== undefined && data.content !== note.content) {
      await this.db.prepare(
        `INSERT INTO note_versions (id, note_id, account_id, version, title, content, source, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'edit', ?7)`
      ).bind(newId(), id, this.accountId, note.version, note.title, note.content, now()).run();
    }
    await this.db.prepare(
      `UPDATE notes SET ${updates.join(', ')} WHERE id = ? AND account_id = ?`
    ).bind(...params).run();
    return this.getNote(id);
  }

  async deleteNote(id: string, permanent: boolean = false): Promise<void> {
    const note = await this.getNote(id);
    if (!note) throw new StoreError('Note not found', 404);
    if (permanent) {
      await this.db.prepare('DELETE FROM notes WHERE id = ?1 AND account_id = ?2').bind(id, this.accountId).run();
    } else {
      const t = now();
      await this.db.prepare(
        `UPDATE notes SET deleted_at = ?1, purge_at = ?2, updated_at = ?1 WHERE id = ?3 AND account_id = ?4`
      ).bind(t, t + 30 * 24 * 60 * 60 * 1000, id, this.accountId).run();
    }
  }

  async restoreNote(id: string): Promise<any> {
    const note = await this.getNote(id);
    if (!note || !note.deleted_at) throw new StoreError('Note not in trash', 404);
    const t = now();
    await this.db.prepare(
      `UPDATE notes SET deleted_at = NULL, purge_at = NULL, updated_at = ?1 WHERE id = ?2 AND account_id = ?3`
    ).bind(t, id, this.accountId).run();
    return this.getNote(id);
  }

  async listNoteVersions(noteId: string): Promise<any[]> {
    const { results } = await this.db.prepare(
      'SELECT * FROM note_versions WHERE note_id = ?1 AND account_id = ?2 ORDER BY version DESC LIMIT 100'
    ).bind(noteId, this.accountId).all();
    return results ?? [];
  }

  // ── Tag Operations ───────────────────────────────────────────────────────
  async listTags(): Promise<any[]> {
    const { results } = await this.db.prepare(
      'SELECT * FROM tags WHERE account_id = ?1 ORDER BY name'
    ).bind(this.accountId).all();
    return results ?? [];
  }

  async getOrCreateTag(name: string): Promise<string> {
    name = name.trim().toLowerCase();
    if (!name) throw new StoreError('Tag name required', 400);
    let tag = await this.db.prepare('SELECT id FROM tags WHERE account_id = ?1 AND name = ?2').bind(this.accountId, name).first<{ id: string }>();
    if (tag) return tag.id;
    const id = newId();
    await this.db.prepare('INSERT INTO tags (id, account_id, name, created_at) VALUES (?1, ?2, ?3, ?4)').bind(id, this.accountId, name, now()).run();
    return id;
  }

  async setNoteTags(noteId: string, tagNames: string[]): Promise<void> {
    await this.db.prepare('DELETE FROM note_tags WHERE note_id = ?1').bind(noteId).run();
    for (const name of tagNames) {
      const tagId = await this.getOrCreateTag(name);
      await this.db.prepare('INSERT INTO note_tags (note_id, tag_id) VALUES (?1, ?2)').bind(noteId, tagId).run();
    }
  }

  // ── Settings ─────────────────────────────────────────────────────────────
  async getSettings(): Promise<Record<string, string>> {
    const { results } = await this.db.prepare(
      'SELECT key, value FROM settings WHERE account_id = ?1'
    ).bind(this.accountId).all<{ key: string; value: string }>();
    const obj: Record<string, string> = {};
    for (const r of results ?? []) obj[r.key] = r.value;
    return obj;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.prepare(
      `INSERT INTO settings (account_id, key, value, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(account_id, key) DO UPDATE SET value = ?3, updated_at = ?4`
    ).bind(this.accountId, key, value, now()).run();
  }

  // ── Search (FTS5) ────────────────────────────────────────────────────────
  async searchNotes(query: string, limit: number = 50): Promise<any[]> {
    const { results } = await this.db.prepare(
      `SELECT n.* FROM notes n
       JOIN notes_fts f ON n.rowid = f.rowid
       WHERE n.account_id = ?1 AND n.deleted_at IS NULL AND notes_fts MATCH ?2
       ORDER BY rank LIMIT ?3`
    ).bind(this.accountId, query, limit).all();
    return results ?? [];
  }

  // ── Private helpers ──────────────────────────────────────────────────────
}
