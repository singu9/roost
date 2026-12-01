// ─────────────────────────────────────────────────────────────────────────────
// drive.ts — file drive on its own D1 database (binding FILES_DB)
// Same model as d1-driver: every file AND folder is a row in `nodes`, keyed by
// its full path; file bytes live in `chunks` (512 KiB per row). The root '/'
// is implicit and has no row.
// ─────────────────────────────────────────────────────────────────────────────

import type { D1Database } from '@cloudflare/workers-types';
import { now, normPath, parentOf, baseName, assertChildPath, guessMime, escapeLike, StoreError } from './util';

export const CHUNK_SIZE = 512 * 1024;                    // 512 KiB per D1 row
export const CHUNKS_PER_PIECE = 8;
export const PIECE_MAX = CHUNKS_PER_PIECE * CHUNK_SIZE;  // 4 MiB
export const MAX_FILE_SIZE = 50 * 1024 * 1024;           // 50 MiB

export { StoreError };

export interface DriveNode {
  id: number;
  path: string;
  parent_path: string;
  name: string;
  is_folder: number;
  size: number;
  mime: string;
  created_at: number;
  updated_at: number;
}

const ROOT: DriveNode = { id: 0, path: '/', parent_path: '', name: '/', is_folder: 1, size: 0, mime: '', created_at: 0, updated_at: 0 };

/** SQL condition for "this path or anything under it" (binds ?N and ?N+1). */
function subtreeLike(path: string): string {
  return escapeLike(path) + '/%';
}

export class DriveStore {
  constructor(private db: D1Database) {}

  // ── Reads ────────────────────────────────────────────────────────────────
  async getNode(path: string): Promise<DriveNode | null> {
    path = normPath(path);
    if (path === '/') return ROOT;
    return await this.db.prepare('SELECT * FROM nodes WHERE path = ?1').bind(path).first<DriveNode>();
  }

  async listChildren(folderPath: string): Promise<DriveNode[]> {
    folderPath = normPath(folderPath);
    const { results } = await this.db.prepare(
      'SELECT * FROM nodes WHERE parent_path = ?1 ORDER BY is_folder DESC, name COLLATE NOCASE'
    ).bind(folderPath).all<DriveNode>();
    return results ?? [];
  }

  /** Every folder path, for move/copy pickers. */
  async listAllFolders(): Promise<string[]> {
    const { results } = await this.db.prepare(
      'SELECT path FROM nodes WHERE is_folder = 1 ORDER BY path'
    ).all<{ path: string }>();
    return ['/', ...(results?.map((r) => r.path) ?? [])];
  }

  async getUsage(): Promise<{ files: number; bytes: number; folders: number }> {
    const r = await this.db.prepare(
      'SELECT SUM(is_folder = 0) AS files, COALESCE(SUM(CASE WHEN is_folder = 0 THEN size END), 0) AS bytes, SUM(is_folder = 1) AS folders FROM nodes'
    ).first<{ files: number | null; bytes: number; folders: number | null }>();
    return { files: r?.files ?? 0, bytes: r?.bytes ?? 0, folders: r?.folders ?? 0 };
  }

  // ── Folders ──────────────────────────────────────────────────────────────
  async createFolder(path: string): Promise<void> {
    path = assertChildPath(path);
    const existing = await this.getNode(path);
    if (existing) throw new StoreError(existing.is_folder ? 'Folder already exists' : 'A file exists at that path', 409);
    const parent = parentOf(path)!;
    const p = await this.getNode(parent);
    if (!p) throw new StoreError('Parent folder not found', 409);
    if (!p.is_folder) throw new StoreError('Parent is a file', 409);
    const t = now();
    await this.db.prepare(
      'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) VALUES (?1, ?2, ?3, 1, 0, ?4, ?5, ?5)'
    ).bind(path, parent, baseName(path), 'inode/directory', t).run();
  }

  /** Create a folder and any missing parents. */
  async mkdirp(path: string): Promise<void> {
    path = normPath(path);
    if (path === '/') return;
    let cur = '';
    for (const part of path.split('/').filter(Boolean)) {
      cur += '/' + part;
      const n = await this.getNode(cur);
      if (!n) await this.createFolder(cur);
      else if (!n.is_folder) throw new StoreError(`A file exists at ${cur}`, 409);
    }
  }

  // ── Uploads ──────────────────────────────────────────────────────────────
  async initFile(path: string, mime: string, sizeHint: number = 0): Promise<number> {
    path = assertChildPath(path);
    const parent = parentOf(path)!;
    await this.mkdirp(parent);
    const prev = await this.getNode(path);
    if (prev && prev.is_folder) throw new StoreError('A folder exists at that path', 409);
    if (prev) await this.deleteFileRow(prev.id);
    const t = now();
    const r = await this.db.prepare(
      'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
      'VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?6) RETURNING id'
    ).bind(path, parent, baseName(path), sizeHint, mime || guessMime(path), t).first<{ id: number }>();
    return r!.id;
  }

  async putPiece(nodeId: number, pieceSeq: number, bytes: Uint8Array): Promise<void> {
    if (bytes.byteLength > PIECE_MAX) throw new StoreError(`Piece too large (max ${PIECE_MAX} bytes)`, 413);
    if (!Number.isInteger(pieceSeq) || pieceSeq < 0) throw new StoreError('Bad seq', 400);
    const n = await this.db.prepare('SELECT is_folder FROM nodes WHERE id = ?1').bind(nodeId).first<{ is_folder: number }>();
    if (!n || n.is_folder) throw new StoreError('Upload target not found', 404);
    const stmts = [];
    for (let i = 0; i * CHUNK_SIZE < bytes.byteLength; i++) {
      stmts.push(
        this.db.prepare('INSERT OR REPLACE INTO chunks (node_id, seq, data) VALUES (?1, ?2, ?3)')
          .bind(nodeId, pieceSeq * CHUNKS_PER_PIECE + i, bytes.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, bytes.byteLength)))
      );
    }
    if (stmts.length) await this.db.batch(stmts);
  }

  async finishFile(nodeId: number, expectedSize: number): Promise<number> {
    if (!Number.isInteger(nodeId)) throw new StoreError('Bad id', 400);
    if (expectedSize > MAX_FILE_SIZE) throw new StoreError('Max file size is 50 MB', 413);
    const r = await this.db.prepare(
      'SELECT COALESCE(SUM(length(data)), 0) AS total FROM chunks WHERE node_id = ?1'
    ).bind(nodeId).first<{ total: number }>();
    const total = r?.total ?? 0;
    if (total !== expectedSize) throw new StoreError(`Size mismatch: expected ${expectedSize}, got ${total}`, 400);
    await this.db.prepare('UPDATE nodes SET size = ?1, updated_at = ?2 WHERE id = ?3').bind(total, now(), nodeId).run();
    return total;
  }

  async readFile(path: string): Promise<{ node: DriveNode; bytes: Uint8Array }> {
    path = assertChildPath(path);
    const node = await this.getNode(path);
    if (!node) throw new StoreError('File not found', 404);
    if (node.is_folder) throw new StoreError('Is a folder', 400);
    const { results } = await this.db.prepare('SELECT data FROM chunks WHERE node_id = ?1 ORDER BY seq').bind(node.id).all();
    const bytes = new Uint8Array(node.size);
    let offset = 0;
    for (const row of results ?? []) {
      const data = new Uint8Array(row.data as ArrayBuffer);
      bytes.set(data, offset);
      offset += data.length;
    }
    return { node, bytes };
  }

  // ── Delete / move / copy ─────────────────────────────────────────────────
  async deleteNode(path: string): Promise<void> {
    path = assertChildPath(path);
    const node = await this.getNode(path);
    if (!node) throw new StoreError('Not found', 404);
    if (!node.is_folder) return this.deleteFileRow(node.id);
    const like = subtreeLike(path);
    await this.db.batch([
      this.db.prepare(
        "DELETE FROM chunks WHERE node_id IN (SELECT id FROM nodes WHERE path = ?1 OR path LIKE ?2 ESCAPE '\\')"
      ).bind(path, like),
      this.db.prepare("DELETE FROM nodes WHERE path = ?1 OR path LIKE ?2 ESCAPE '\\'").bind(path, like),
    ]);
  }

  async moveNode(fromPath: string, toPath: string): Promise<void> {
    fromPath = assertChildPath(fromPath);
    toPath = assertChildPath(toPath);
    if (fromPath === toPath) return;
    const from = await this.getNode(fromPath);
    if (!from) throw new StoreError('Source not found', 404);
    if (from.is_folder && toPath.startsWith(fromPath + '/')) throw new StoreError('Cannot move a folder into itself', 409);
    const toParent = parentOf(toPath)!;
    await this.mkdirp(toParent);
    const existing = await this.getNode(toPath);
    if (existing) {
      if (existing.is_folder || from.is_folder) throw new StoreError('Destination exists', 409);
      await this.deleteFileRow(existing.id); // overwrite file
    }
    const t = now();
    // The node itself
    await this.db.prepare(
      'UPDATE nodes SET path = ?1, parent_path = ?2, name = ?3, updated_at = ?4 WHERE id = ?5'
    ).bind(toPath, toParent, baseName(toPath), t, from.id).run();
    if (from.is_folder) {
      // Everything under it: swap the path prefix (parent_path shares it)
      await this.db.prepare(
        'UPDATE nodes SET path = ?2 || substr(path, ?3 + 1), parent_path = ?2 || substr(parent_path, ?3 + 1) ' +
        "WHERE path LIKE ?4 ESCAPE '\\'"
      ).bind(fromPath, toPath, fromPath.length, subtreeLike(fromPath)).run();
    }
  }

  async copyNode(fromPath: string, toPath: string): Promise<void> {
    fromPath = assertChildPath(fromPath);
    toPath = assertChildPath(toPath);
    const from = await this.getNode(fromPath);
    if (!from) throw new StoreError('Source not found', 404);
    if (from.is_folder && (toPath === fromPath || toPath.startsWith(fromPath + '/'))) {
      throw new StoreError('Cannot copy a folder into itself', 409);
    }
    const toParent = parentOf(toPath)!;
    await this.mkdirp(toParent);
    const existing = await this.getNode(toPath);
    if (existing) {
      if (existing.is_folder || from.is_folder) throw new StoreError('Destination exists', 409);
      await this.deleteFileRow(existing.id);
    }
    const nodes: DriveNode[] = from.is_folder
      ? ((await this.db.prepare(
          "SELECT * FROM nodes WHERE path = ?1 OR path LIKE ?2 ESCAPE '\\' ORDER BY path"
        ).bind(fromPath, subtreeLike(fromPath)).all<DriveNode>()).results ?? [])
      : [from];
    const t = now();
    for (const n of nodes) {
      const newPath = toPath + n.path.slice(fromPath.length);
      const r = await this.db.prepare(
        'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
        'VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) RETURNING id'
      ).bind(newPath, parentOf(newPath)!, baseName(newPath), n.is_folder, n.size, n.mime, t).first<{ id: number }>();
      if (!n.is_folder) {
        await this.db.prepare(
          'INSERT INTO chunks (node_id, seq, data) SELECT ?1, seq, data FROM chunks WHERE node_id = ?2'
        ).bind(r!.id, n.id).run();
      }
    }
  }

  /** Housekeeping: chunks whose node is gone. */
  async purgeOrphanChunks(): Promise<number> {
    const r = await this.db.prepare('DELETE FROM chunks WHERE node_id NOT IN (SELECT id FROM nodes)').run();
    return r.meta.changes ?? 0;
  }

  private async deleteFileRow(nodeId: number): Promise<void> {
    await this.db.batch([
      this.db.prepare('DELETE FROM chunks WHERE node_id = ?1').bind(nodeId),
      this.db.prepare('DELETE FROM nodes WHERE id = ?1').bind(nodeId),
    ]);
  }
}
