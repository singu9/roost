// ─────────────────────────────────────────────────────────────────────────────
// store.ts — D1 data layer for Kite Agent
// Files are split into CHUNK_SIZE blobs in table `chunks`; metadata in `nodes`.
// Notes, folders, tags, settings in their respective tables.
// ─────────────────────────────────────────────────────────────────────────────

import type { D1Database } from '@cloudflare/workers-types';
import { newId, now, normPath, parentOf, baseName, joinPath, assertName, assertChildPath, guessMime, escapeLike, StoreError } from './util';

// ── Constants ───────────────────────────────────────────────────────────────
export const CHUNK_SIZE = 512 * 1024; // 512 KiB per D1 row
const INSERT_BATCH = 8;               // chunks per db.batch() (8 × 512KiB = 4MiB)
const READ_PAGE = 4;                  // chunk rows per SELECT when reading (4 × 512KiB = 2MiB)
export const CHUNKS_PER_PIECE = 8;
export const PIECE_MAX = CHUNKS_PER_PIECE * CHUNK_SIZE; // 4 MiB
export const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MiB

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

  async createFolder(path: string, isDav: boolean = true): Promise<string> {
    path = assertChildPath(path);
    const existing = await this.getFolderByPath(path);
    if (existing) throw new StoreError('Already exists', 409);
    const parentPath = parentOf(path);
    const parent = parentPath ? await this.getFolderByPath(parentPath) : null;
    if (parentPath && !parent) throw new StoreError('Parent folder not found', 409);
    if (parent && !parent.is_dav && isDav) throw new StoreError('Parent is not a DAV folder', 409);
    const id = newId();
    const t = now();
    await this.db.prepare(
      `INSERT INTO folders (id, account_id, parent_id, name, path, sort_order, is_dav, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8)`
    ).bind(id, this.accountId, parent?.id ?? null, baseName(path), path, isDav ? 1 : 0, t, t).run();
    return id;
  }

  async mkdirp(path: string, isDav: boolean = true): Promise<void> {
    path = normPath(path);
    if (path === '/') return;
    const segs = path.split('/').filter(Boolean);
    let cur = '';
    for (const seg of segs) {
      cur += '/' + seg;
      const existing = await this.getFolderByPath(cur);
      if (!existing) await this.createFolder(cur, isDav);
      else if (!existing.is_dav && isDav) throw new StoreError(`A notes-only folder exists at ${cur}`, 409);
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
    // Update nodes in this folder
    await this.rewriteNodePaths(folder.path, newPath, t);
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
      if (!newParent.is_dav && folder.is_dav) throw new StoreError('Cannot move DAV folder into notes-only folder', 409);
      // Check for circular reference
      let checkId: string | null = newParentId;
      while (checkId) {
        if (checkId === id) throw new StoreError('Cannot move folder into itself', 409);
        const p = await this.getFolderById(checkId);
        checkId = p?.parent_id ?? null;
      }
    }
    // A null parent means the drive root, which is a real row ('/')
    if (!newParentId) newParentId = (await this.getFolderByPath('/'))?.id ?? null;
    const newParentPath = newParentId ? (await this.getFolderById(newParentId))!.path : '/';
    const newPath = joinPath(newParentPath, folder.name);
    const existing = await this.getFolderByPath(newPath);
    if (existing) throw new StoreError('Name already exists in destination', 409);
    const t = now();
    await this.db.prepare(
      `UPDATE folders SET parent_id = ?1, path = ?2, updated_at = ?3 WHERE id = ?4 AND account_id = ?5`
    ).bind(newParentId, newPath, t, id, this.accountId).run();
    await this.updateFolderPathsRecursive(id, newPath, t);
    await this.rewriteNodePaths(folder.path, newPath, t);
  }

  /**
   * Rewrite the path prefix of every node under `fromPath` to `toPath`, then
   * recompute parent_path, name and folder_id from the new path.
   * Call after the folders table already holds the new paths.
   */
  private async rewriteNodePaths(fromPath: string, toPath: string, t: number): Promise<void> {
    const like = escapeLike(fromPath) + '/%';
    await this.db.prepare(
      "UPDATE nodes SET path = ?2 || substr(path, ?3 + 1), updated_at = ?4 " +
      "WHERE account_id = ?5 AND (path = ?1 OR path LIKE ?6 ESCAPE '\\')"
    ).bind(fromPath, toPath, fromPath.length, t, this.accountId, like).run();
    const newLike = escapeLike(toPath) + '/%';
    await this.db.prepare(
      "UPDATE nodes SET " +
      "parent_path = CASE WHEN instr(substr(path, 2), '/') = 0 THEN '/' ELSE rtrim(rtrim(path, replace(path, '/', '')), '/') END, " +
      "name = substr(path, length(rtrim(path, replace(path, '/', ''))) + 1) " +
      "WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')"
    ).bind(this.accountId, toPath, newLike).run();
    await this.db.prepare(
      "UPDATE nodes SET folder_id = (SELECT f.id FROM folders f WHERE f.account_id = nodes.account_id AND f.path = nodes.parent_path) " +
      "WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')"
    ).bind(this.accountId, toPath, newLike).run();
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
    // Delete nodes in this folder
    await this.db.prepare(
      'DELETE FROM nodes WHERE folder_id = ?1 AND account_id = ?2'
    ).bind(id, this.accountId).run();
    // Delete folder
    await this.db.prepare(
      'DELETE FROM folders WHERE id = ?1 AND account_id = ?2'
    ).bind(id, this.accountId).run();
  }

  // ── Node (File/Folder) Operations ────────────────────────────────────────
  async getNode(path: string): Promise<{ id: number; path: string; parent_path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number } | null> {
    path = normPath(path);
    if (path === '/') {
      const rootFolder = await this.getFolderByPath('/');
      if (rootFolder) {
        return { id: 0, path: '/', parent_path: '', name: '/', is_folder: 1, size: 0, mime: '', created_at: rootFolder.created_at, updated_at: rootFolder.updated_at };
      }
      return { id: 0, path: '/', parent_path: '', name: '/', is_folder: 1, size: 0, mime: '', created_at: 0, updated_at: 0 };
    }
    // First try nodes table (files and folders that were created via WebDAV)
    let node = await this.db.prepare(
      'SELECT * FROM nodes WHERE account_id = ?1 AND path = ?2'
    ).bind(this.accountId, path).first<{ id: number; path: string; parent_path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>();
    if (node) return node;
    // Fallback: check folders table (folders created via folder API)
    const folder = await this.getFolderByPath(path);
    if (folder) {
      return {
        id: 0, // folders don't have node IDs
        path: folder.path,
        parent_path: parentOf(folder.path) ?? '',
        name: folder.name,
        is_folder: 1,
        size: 0,
        mime: 'inode/directory',
        created_at: folder.created_at,
        updated_at: folder.updated_at
      };
    }
    return null;
  }

  async getNodeById(id: number): Promise<{ id: number; path: string; parent_path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number } | null> {
    return await this.db.prepare(
      'SELECT * FROM nodes WHERE account_id = ?1 AND id = ?2'
    ).bind(this.accountId, id).first<{ id: number; path: string; parent_path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>();
  }

  async listChildren(folderPath: string): Promise<Array<{ path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>> {
    folderPath = normPath(folderPath);
    // Look up the folder's id (including root '/')
    let folderId: string | null = null;
    if (folderPath === '/') {
      const rootFolder = await this.getFolderByPath('/');
      folderId = rootFolder?.id ?? null;
    } else {
      const folder = await this.getFolderByPath(folderPath);
      if (!folder) return [];
      folderId = folder.id;
    }
    // Get files from nodes table
    const { results: fileResults } = await this.db.prepare(
      'SELECT path, name, is_folder, size, mime, created_at, updated_at ' +
      'FROM nodes WHERE account_id = ?1 AND (folder_id = ?2 OR (?2 IS NULL AND folder_id IS NULL)) ' +
      'ORDER BY is_folder DESC, name COLLATE NOCASE'
    ).bind(this.accountId, folderId).all<{ path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>();
    // Get subfolders from folders table
    const { results: folderResults } = await this.db.prepare(
      'SELECT path, name, 1 as is_folder, 0 as size, \'inode/directory\' as mime, created_at, updated_at ' +
      'FROM folders WHERE account_id = ?1 AND parent_id = ?2 ' +
      'ORDER BY sort_order, name'
    ).bind(this.accountId, folderId).all<{ path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>();
    return [...(fileResults ?? []), ...(folderResults ?? [])];
  }

  async listAllDavFolders(): Promise<string[]> {
    const { results } = await this.db.prepare(
      "SELECT path FROM folders WHERE account_id = ?1 AND is_dav = 1 ORDER BY path"
    ).bind(this.accountId).all<{ path: string }>();
    return ['/', ...(results?.map((r) => r.path) ?? [])];
  }

  async getUsage(): Promise<{ files: number; bytes: number; folders: number }> {
    const f = await this.db.prepare(
      "SELECT COUNT(*) AS files, COALESCE(SUM(size),0) AS bytes FROM nodes WHERE account_id = ?1 AND is_folder = 0"
    ).bind(this.accountId).first<{ files: number; bytes: number }>();
    const d = await this.db.prepare(
      "SELECT COUNT(*) AS folders FROM folders WHERE account_id = ?1 AND is_dav = 1"
    ).bind(this.accountId).first<{ folders: number }>();
    return { files: f?.files ?? 0, bytes: f?.bytes ?? 0, folders: d?.folders ?? 0 };
  }

  async initFile(path: string, mime: string, sizeHint: number = 0): Promise<number> {
    path = assertChildPath(path);
    await this.mkdirp(parentOf(path)!);
    const prev = await this.getNode(path);
    if (prev && prev.is_folder) throw new StoreError('A folder exists at that path', 409);
    if (prev) {
      await this.dropChunks(prev.id);
      await this.deleteRow(prev.id);
    }
    const t = now();
    const folder = await this.getFolderByPath(parentOf(path)!);
    const r = await this.db.prepare(
      'INSERT INTO nodes (account_id, folder_id, path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
      'VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9) RETURNING id'
    ).bind(this.accountId, folder?.id ?? null, path, normPath(parentOf(path)!), baseName(path), sizeHint, mime || guessMime(path), t, t).first<{ id: number }>();
    return r!.id;
  }

  async putPiece(nodeId: number, pieceSeq: number, bytes: Uint8Array): Promise<void> {
    if (bytes.byteLength > PIECE_MAX) {
      throw new StoreError(`Piece too large (max ${PIECE_MAX} bytes)`, 413);
    }
    if (!Number.isInteger(pieceSeq) || pieceSeq < 0) throw new StoreError('Bad seq', 400);
    const n = await this.db.prepare('SELECT is_folder FROM nodes WHERE id = ?1 AND account_id = ?2').bind(nodeId, this.accountId).first();
    if (!n || n.is_folder) throw new StoreError('Upload target not found', 404);
    const stmts = [];
    for (let i = 0; i * CHUNK_SIZE < bytes.byteLength; i++) {
      stmts.push(
        this.db.prepare('INSERT OR REPLACE INTO chunks (node_id, seq, data) VALUES (?, ?, ?)')
          .bind(nodeId, pieceSeq * CHUNKS_PER_PIECE + i, bytes.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, bytes.byteLength)))
      );
    }
    if (stmts.length) await this.db.batch(stmts);
  }

  async finishFile(nodeId: number, expectedSize: number): Promise<number> {
    if (!Number.isInteger(nodeId)) throw new StoreError('Bad id', 400);
    if (expectedSize > MAX_FILE_SIZE) throw new StoreError('Max file size is 50 MB', 413);
    const { results: chunks } = await this.db.prepare(
      'SELECT seq, length(data) as len FROM chunks WHERE node_id = ?1 ORDER BY seq'
    ).bind(nodeId).all();
    const total = chunks.reduce((sum: number, c: any) => sum + c.len, 0);
    if (total !== expectedSize) {
      throw new StoreError(`Size mismatch: expected ${expectedSize}, got ${total}`, 400);
    }
    const t = now();
    await this.db.prepare(
      'UPDATE nodes SET size = ?1, updated_at = ?2 WHERE id = ?3 AND account_id = ?4'
    ).bind(total, t, nodeId, this.accountId).run();
    return total;
  }

  async readFile(path: string): Promise<{ node: any; bytes: Uint8Array }> {
    path = assertChildPath(path);
    const node = await this.getNode(path);
    if (!node) throw new StoreError('File not found', 404);
    if (node.is_folder) throw new StoreError('Is a folder', 400);
    const { results: chunks } = await this.db.prepare(
      'SELECT data FROM chunks WHERE node_id = ?1 ORDER BY seq'
    ).bind(node.id).all();
    const total = node.size;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks ?? []) {
      const data = chunk.data as Uint8Array;
      bytes.set(data, offset);
      offset += data.length;
    }
    return { node, bytes };
  }

  async deleteNode(path: string): Promise<void> {
    path = assertChildPath(path);
    const node = await this.getNode(path);
    if (!node) throw new StoreError('Not found', 404);
    if (node.is_folder) {
      const like = escapeLike(path) + '/%';
      // Drop chunks + rows for every file/folder node under this path
      await this.db.prepare(
        "DELETE FROM chunks WHERE node_id IN (SELECT id FROM nodes WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\'))"
      ).bind(this.accountId, path, like).run();
      await this.db.prepare(
        "DELETE FROM nodes WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')"
      ).bind(this.accountId, path, like).run();
      // Remove the folder and its subfolders from the folders table (deepest first)
      await this.db.prepare(
        "DELETE FROM folders WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')"
      ).bind(this.accountId, path, like).run();
      return;
    }
    await this.dropChunks(node.id);
    await this.deleteRow(node.id);
  }

  async moveNode(fromPath: string, toPath: string): Promise<void> {
    fromPath = assertChildPath(fromPath);
    toPath = assertChildPath(toPath);
    const fromNode = await this.getNode(fromPath);
    if (!fromNode) throw new StoreError('Source not found', 404);
    const toParent = parentOf(toPath)!;
    await this.mkdirp(toParent);
    const existing = await this.getNode(toPath);
    if (existing) {
      if (existing.is_folder !== fromNode.is_folder) throw new StoreError('Type mismatch', 409);
      if (existing.is_folder) throw new StoreError('Destination folder exists', 409);
      // Overwrite file
      await this.dropChunks(existing.id);
      await this.deleteRow(existing.id);
    }
    if (fromNode.is_folder && (toPath === fromPath || toPath.startsWith(fromPath + '/'))) {
      throw new StoreError('Cannot move a folder into itself', 409);
    }
    const toFolder = await this.getFolderByPath(toParent);
    const t = now();
    if (fromNode.is_folder) {
      const like = escapeLike(fromPath) + '/%';
      const fromLen = fromPath.length;
      // Rewrite the path prefix only (REPLACE would hit every occurrence)
      await this.db.prepare(
        "UPDATE folders SET path = ?2 || substr(path, ?3 + 1), updated_at = ?4 " +
        "WHERE account_id = ?5 AND (path = ?1 OR path LIKE ?6 ESCAPE '\\')"
      ).bind(fromPath, toPath, fromLen, t, this.accountId, like).run();
      // The moved folder itself: new parent + new name
      await this.db.prepare(
        'UPDATE folders SET parent_id = ?1, name = ?2 WHERE account_id = ?3 AND path = ?4'
      ).bind(toFolder?.id ?? null, baseName(toPath), this.accountId, toPath).run();
      await this.rewriteNodePaths(fromPath, toPath, t);
    } else {
      await this.db.prepare(
        'UPDATE nodes SET path = ?1, parent_path = ?2, folder_id = ?3, name = ?4, updated_at = ?5 WHERE id = ?6 AND account_id = ?7'
      ).bind(toPath, normPath(toParent), toFolder?.id ?? null, baseName(toPath), t, fromNode.id, this.accountId).run();
    }
  }

  async copyNode(fromPath: string, toPath: string): Promise<void> {
    fromPath = assertChildPath(fromPath);
    toPath = assertChildPath(toPath);
    const fromNode = await this.getNode(fromPath);
    if (!fromNode) throw new StoreError('Source not found', 404);
    const toParent = parentOf(toPath)!;
    await this.mkdirp(toParent);
    const existing = await this.getNode(toPath);
    if (existing) {
      if (existing.is_folder !== fromNode.is_folder) throw new StoreError('Type mismatch', 409);
      if (existing.is_folder) throw new StoreError('Destination folder exists', 409);
      await this.dropChunks(existing.id);
      await this.deleteRow(existing.id);
    }
    const toFolder = await this.getFolderByPath(toParent);
    const t = now();
    if (fromNode.is_folder) {
      // Copy folder recursively
      const { results: allNodes } = await this.db.prepare(
        'SELECT * FROM nodes WHERE account_id = ?1 AND (path = ?2 OR path LIKE ?2 || \'/%\') ORDER BY path'
      ).bind(this.accountId, fromPath).all<{ id: number; path: string; parent_path: string; name: string; is_folder: number; size: number; mime: string; created_at: number; updated_at: number }>();
      const pathMap = new Map<string, string>();
      for (const node of allNodes ?? []) {
        const newPath = node.path.replace(fromPath, toPath);
        pathMap.set(node.path, newPath);
      }
      for (const node of allNodes ?? []) {
        const newPath = pathMap.get(node.path)!;
        const newParentPath = parentOf(newPath)!;
        const newFolder = await this.getFolderByPath(newParentPath);
        if (node.is_folder) {
          const newId_ = newId();
          await this.db.prepare(
            'INSERT INTO folders (id, account_id, parent_id, name, path, is_dav, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)'
          ).bind(newId_, this.accountId, newFolder?.id ?? null, baseName(newPath), newPath, node.created_at, t).run();
        } else {
          const r = await this.db.prepare(
            'INSERT INTO nodes (account_id, folder_id, path, parent_path, name, is_folder, size, mime, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9) RETURNING id'
          ).bind(this.accountId, newFolder?.id ?? null, newPath, normPath(newParentPath), baseName(newPath), node.size, node.mime, node.created_at, t).first<{ id: number }>();
          // Copy chunks
          const { results: chunks } = await this.db.prepare('SELECT seq, data FROM chunks WHERE node_id = ?1 ORDER BY seq').bind(node.id).all<{ seq: number; data: Uint8Array }>();
          const insertStmts = (chunks ?? []).map((c) =>
            this.db.prepare('INSERT INTO chunks (node_id, seq, data) VALUES (?, ?, ?)').bind(r!.id, c.seq, c.data)
          );
          if (insertStmts.length) await this.db.batch(insertStmts);
        }
      }
    } else {
      const r = await this.db.prepare(
        'INSERT INTO nodes (account_id, folder_id, path, parent_path, name, is_folder, size, mime, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9) RETURNING id'
      ).bind(this.accountId, toFolder?.id ?? null, toPath, normPath(toParent), baseName(toPath), fromNode.size, fromNode.mime, fromNode.created_at, t).first<{ id: number }>();
      const { results: chunks } = await this.db.prepare('SELECT seq, data FROM chunks WHERE node_id = ?1 ORDER BY seq').bind(fromNode.id).all<{ seq: number; data: Uint8Array }>();
      const insertStmts = (chunks ?? []).map((c) =>
        this.db.prepare('INSERT INTO chunks (node_id, seq, data) VALUES (?, ?, ?)').bind(r!.id, c.seq, c.data)
      );
      if (insertStmts.length) await this.db.batch(insertStmts);
    }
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
  private async dropChunks(nodeId: number): Promise<void> {
    await this.db.prepare('DELETE FROM chunks WHERE node_id = ?1').bind(nodeId).run();
  }

  private async deleteRow(nodeId: number): Promise<void> {
    await this.db.prepare('DELETE FROM nodes WHERE id = ?1 AND account_id = ?2').bind(nodeId, this.accountId).run();
  }
}