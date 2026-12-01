// ─────────────────────────────────────────────────────────────────────────────
// store.ts — D1 data layer for the Drive (ported from d1-driver's store.js).
// Files are split into CHUNK_SIZE blobs in table `chunks`; metadata in `nodes`.
// ─────────────────────────────────────────────────────────────────────────────

import { chunkLayoutOk, chunkSpan, sliceInChunk } from './range';
import type { ByteRange } from './range';

export const CHUNK_SIZE = 512 * 1024; // 512 KiB per D1 row — safely under limits
const INSERT_BATCH = 8;               // chunks per db.batch() (8 × 512KiB = 4MiB)
const PARAM_BATCH = 80;               // max bound params per statement (D1 limit: 100)
const READ_PAGE = 4;                  // chunk rows per SELECT when reading (4 × 512KiB = 2MiB)

// One HTTP upload piece = up to 8 chunks. Chunk seq = pieceSeq * CHUNKS_PER_PIECE + i,
// so pieces can be uploaded in parallel / out of order without seq collisions.
export const CHUNKS_PER_PIECE = 8;
export const PIECE_MAX = CHUNKS_PER_PIECE * CHUNK_SIZE; // 4 MiB

// Max file size. Workers (free) have 128 MB memory; downloads stream chunk pages
// (readRangeBody), but WebDAV PUT still buffers the body, so keep this well below that.
export const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MiB

// Rows being written by writeFile/copy live under this (never-listed) parent
// until they are swapped into place atomically.
const STAGE = '/.__stage__';
const STAGE_TTL_MS = 60 * 60 * 1000;
const rand = () => Math.random().toString(36).slice(2, 10);

export class StoreError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function now() { return Date.now(); }

// ── Path helpers ────────────────────────────────────────────────────────────
export function normPath(input: unknown): string {
  if (input === null || input === undefined) return '/';
  let p = String(input).replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

export function parentOf(input: unknown): string | null {
  const p = normPath(input);
  if (p === '/') return null;
  const i = p.lastIndexOf('/');
  return i === 0 ? '/' : p.slice(0, i);
}

export function baseName(input: unknown): string {
  const p = normPath(input);
  if (p === '/') return '';
  return p.slice(p.lastIndexOf('/') + 1);
}

export function joinPath(parent: string, name: string): string {
  parent = normPath(parent);
  return parent === '/' ? '/' + name : parent + '/' + name;
}

const NAME_RE = /[\/\x00-\x1f]/;
export function assertName(input: unknown): string {
  const name = String(input ?? '').trim();
  if (!name || name === '.' || name === '..' || NAME_RE.test(name) || name.length > 255) {
    throw new StoreError('Invalid name', 400);
  }
  return name;
}

export function assertChildPath(input: unknown): string {
  const path = normPath(input);
  if (path === '/') throw new StoreError('Reserved path', 400);
  if (path.length > 1024) throw new StoreError('Path too long', 400);
  assertName(baseName(path));
  return path;
}


// ── Reads ───────────────────────────────────────────────────────────────────
export async function getNode(db: D1Database, path: any) {
  path = normPath(path);
  if (path === '/') {
    return { id: 0, path: '/', parent_path: '', name: '', is_folder: 1,
             size: 0, mime: '', created_at: 0, updated_at: 0 };
  }
  return await db.prepare('SELECT * FROM nodes WHERE path = ?').bind(path).first();
}

export async function listChildren(db: D1Database, path: any) {
  path = normPath(path);
  const r: any = await db.prepare(
    'SELECT path, name, is_folder, size, mime, created_at, updated_at ' +
    'FROM nodes WHERE parent_path = ? ' +
    'ORDER BY is_folder DESC, name COLLATE NOCASE'
  ).bind(path).all();
  return r.results as any[];
}

export async function listAllFolders(db: D1Database) {
  const r: any = await db.prepare(
    "SELECT path FROM nodes WHERE is_folder = 1 ORDER BY path"
  ).all();
  return ['/', ...r.results.map((r: any) => r.path as string)];
}

export async function getUsage(db: D1Database) {
  const f: any = await db.prepare(
    "SELECT COUNT(*) AS files, COALESCE(SUM(size),0) AS bytes FROM nodes WHERE is_folder = 0"
  ).first();
  const d: any = await db.prepare(
    "SELECT COUNT(*) AS folders FROM nodes WHERE is_folder = 1"
  ).first();
  return { files: f.files, bytes: f.bytes, folders: d.folders };
}

async function selectSubtree(db: D1Database, path: any) {
  path = normPath(path);
  // Prefix match with substr(), not LIKE: D1 rejects LIKE patterns over 50 bytes
  // ("LIKE or GLOB pattern too complex"), which deep paths such as
  // /Attachments/<note title>/<file> easily exceed.
  const prefix = path + '/';
  const r: any = await db.prepare(
    "SELECT * FROM nodes WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2 ORDER BY path"
  ).bind(path, prefix).all();
  return r.results as any[];
}

// ── Folder operations ───────────────────────────────────────────────────────
async function mustBeFolder(db: D1Database, path: any) {
  const n = await getNode(db, path);
  if (!n) throw new StoreError(`Folder not found: ${path}`, 409);
  if (!n.is_folder) throw new StoreError(`Not a folder: ${path}`, 409);
  return n;
}

export async function createFolder(db: D1Database, path: any) {
  path = assertChildPath(path);
  const existing = await getNode(db, path);
  if (existing) throw new StoreError('Already exists', 409);
  await mustBeFolder(db, parentOf(path));
  const t = now();
  await db.prepare(
    'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
    'VALUES (?, ?, ?, 1, 0, ?, ?, ?)'
  ).bind(path, normPath(parentOf(path)), baseName(path), '', t, t).run();
}

// Create every missing folder along a path (like mkdir -p).
export async function mkdirp(db: D1Database, path: any) {
  path = normPath(path);
  if (path === '/') return;
  const segs = path.split('/').filter(Boolean);
  let cur = '';
  for (const seg of segs) {
    cur += '/' + seg;
    const n = await getNode(db, cur);
    if (!n) await createFolder(db, cur);
    else if (!n.is_folder) throw new StoreError(`A file exists at ${cur}`, 409);
  }
}

// ── File write (chunked) ────────────────────────────────────────────────────
async function insertChunks(db: D1Database, nodeId: any, bytes: any) {
  const total = Math.ceil(bytes.byteLength / CHUNK_SIZE) || 0;
  let batch: D1PreparedStatement[] = [];
  for (let seq = 0; seq < total; seq++) {
    batch.push(db.prepare('INSERT INTO chunks (node_id, seq, data) VALUES (?, ?, ?)')
      .bind(nodeId, seq, bytes.slice(seq * CHUNK_SIZE, (seq + 1) * CHUNK_SIZE)));
    if (batch.length >= INSERT_BATCH) { await db.batch(batch); batch = []; }
  }
  if (batch.length) await db.batch(batch);
}

async function dropChunks(db: D1Database, nodeId: any) {
  await db.prepare('DELETE FROM chunks WHERE node_id = ?').bind(nodeId).run();
}

// Create a fresh file node; silently replaces an existing file at the same path.
// Returns the new node id. Does NOT write payload (used by chunked upload init).
export async function initFile(db: D1Database, path: any, mime: any, sizeHint: any = 0) {
  path = assertChildPath(path);
  await mustBeFolder(db, parentOf(path));
  const prev = await getNode(db, path);
  if (prev && prev.is_folder) throw new StoreError('A folder exists at that path', 409);
  if (prev) { await dropChunks(db, prev.id); await deleteRow(db, prev.id); }
  const t = now();
  const r: any = await db.prepare(
    'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
    'VALUES (?, ?, ?, 0, ?, ?, ?, ?) RETURNING id'
  ).bind(path, normPath(parentOf(path)), baseName(path), sizeHint, mime || guessMime(path), t, t)
   .first();
  return r.id;
}

// Store one upload piece (<= 4 MiB). It is split into 512 KiB rows because a
// single D1 row/BLOB cannot exceed ~2 MB.
export async function putPiece(db: D1Database, id: any, pieceSeq: any, bytes: any) {
  if (bytes.byteLength > PIECE_MAX) {
    throw new StoreError(`Piece too large (max ${PIECE_MAX} bytes)`, 413);
  }
  if (!Number.isInteger(pieceSeq) || pieceSeq < 0) throw new StoreError('Bad seq', 400);
  const n: any = await db.prepare('SELECT is_folder FROM nodes WHERE id = ?').bind(id).first();
  if (!n || n.is_folder) throw new StoreError('Upload target not found', 404);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i * CHUNK_SIZE < bytes.byteLength; i++) {
    stmts.push(
      db.prepare('INSERT OR REPLACE INTO chunks (node_id, seq, data) VALUES (?, ?, ?)')
        .bind(id, pieceSeq * CHUNKS_PER_PIECE + i,
              bytes.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, bytes.byteLength))));
  }
  if (stmts.length) await db.batch(stmts);
}

// Finalize a chunked upload: verify received bytes and set final size.
export async function finishFile(db: D1Database, id: any, expectedSize: any) {
  const agg: any = await db.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)),0) AS bytes FROM chunks WHERE node_id = ?'
  ).bind(id).first();
  if (agg.bytes !== expectedSize) {
    throw new StoreError(`Size mismatch: sent ${agg.bytes} bytes, expected ${expectedSize}`, 400);
  }
  await db.prepare('UPDATE nodes SET size = ?, updated_at = ? WHERE id = ?')
    .bind(expectedSize, now(), id).run();
  return agg.bytes;
}

// One-shot write of a whole file from a single buffer.
// The new content is staged under a hidden parent, verified, and then swapped in
// with the old file removal inside one batch (transaction), so a failure midway
// never leaves a half-written or missing file.
export async function writeFile(db: D1Database, path: any, bytes: any, mime: any) {
  path = assertChildPath(path);
  if (bytes.byteLength > MAX_FILE_SIZE) throw new StoreError('File too large (max 50 MB)', 413);
  await mustBeFolder(db, parentOf(path));
  const prev = await getNode(db, path);
  if (prev && prev.is_folder) throw new StoreError('A folder exists at that path', 409);

  const t = now();
  // Opportunistic cleanup of abandoned staging rows.
  await db.batch([
    db.prepare('DELETE FROM chunks WHERE node_id IN (SELECT id FROM nodes WHERE parent_path = ? AND updated_at < ?)')
      .bind(STAGE, t - STAGE_TTL_MS),
    db.prepare('DELETE FROM nodes WHERE parent_path = ? AND updated_at < ?').bind(STAGE, t - STAGE_TTL_MS),
  ]);

  const stagePath = `${STAGE}/${t}-${rand()}`;
  const r: any = await db.prepare(
    'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
    'VALUES (?, ?, ?, 0, ?, ?, ?, ?) RETURNING id'
  ).bind(stagePath, STAGE, baseName(path), bytes.byteLength, mime || guessMime(path),
         (prev && prev.created_at) || t, t).first();
  const id = r.id;
  try {
    await insertChunks(db, id, bytes);
    const agg: any = await db.prepare(
      'SELECT COALESCE(SUM(LENGTH(data)),0) AS bytes FROM chunks WHERE node_id = ?'
    ).bind(id).first();
    if (agg.bytes !== bytes.byteLength) throw new StoreError('Write verification failed', 500);
  } catch (e) {
    try { await dropChunks(db, id); await deleteRow(db, id); } catch { /* best effort */ }
    throw e;
  }
  const stmts: D1PreparedStatement[] = [];
  if (prev) {
    stmts.push(db.prepare('DELETE FROM chunks WHERE node_id = ?').bind(prev.id));
    stmts.push(db.prepare('DELETE FROM nodes WHERE id = ?').bind(prev.id));
  }
  stmts.push(db.prepare('UPDATE nodes SET path = ?, parent_path = ?, name = ?, updated_at = ? WHERE id = ?')
    .bind(path, normPath(parentOf(path)), baseName(path), now(), id));
  await db.batch(stmts);
  return id;
}

// ── File read ───────────────────────────────────────────────────────────────
export async function readFile(db: D1Database, path: any) {
  const node: any = await getNode(db, path);
  if (!node) throw new StoreError('Not found', 404);
  if (node.is_folder) throw new StoreError('Is a folder', 400);
  // Pre-allocate the output buffer and fill it page by page, so the file is
  // never held in memory twice (Pages Functions: 128 MB limit).
  let out = new Uint8Array(Number(node.size) || 0);
  let o = 0;
  let offset = 0;
  while (true) {
    const page: any = await db.prepare(
      'SELECT data FROM chunks WHERE node_id = ? ORDER BY seq LIMIT ? OFFSET ?'
    ).bind(node.id, READ_PAGE, offset).all();
    for (const row of page.results) {
      const part = new Uint8Array(row.data);
      if (o + part.length > out.length) {           // size metadata off: grow
        const bigger = new Uint8Array(o + part.length);
        bigger.set(out.subarray(0, o));
        out = bigger;
      }
      out.set(part, o);
      o += part.length;
    }
    if (page.results.length < READ_PAGE) break;
    offset += READ_PAGE;
  }
  if (o !== out.length) out = out.subarray(0, o);
  return { node, bytes: out };
}

// ── Delete / Move / Copy (recursive) ────────────────────────────────────────
async function deleteRow(db: D1Database, id: any) {
  await db.prepare('DELETE FROM nodes WHERE id = ?').bind(id).run();
}

export async function deleteNode(db: D1Database, path: any) {
  path = assertChildPath(path);
  const subtree = await selectSubtree(db, path);
  if (!subtree.length) throw new StoreError('Not found', 404);
  const ids = subtree.map((r) => r.id);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += PARAM_BATCH) {
    const slice = ids.slice(i, i + PARAM_BATCH);
    stmts.push(db.prepare(
      `DELETE FROM chunks WHERE node_id IN (${slice.map(() => '?').join(',')})`
    ).bind(...slice));
  }
  for (let i = 0; i < ids.length; i += PARAM_BATCH) {
    const slice = ids.slice(i, i + PARAM_BATCH);
    stmts.push(db.prepare(
      `DELETE FROM nodes WHERE id IN (${slice.map(() => '?').join(',')})`
    ).bind(...slice));
  }
  await db.batch(stmts);
}

export async function moveNode(db: D1Database, from: any, to: any) {
  from = assertChildPath(from);
  to = assertChildPath(to);
  if (from === to) return;
  if ((to + '/').startsWith(from + '/')) throw new StoreError('Cannot move into itself', 400);
  const src = await getNode(db, from);
  if (!src) throw new StoreError('Source not found', 404);
  await mustBeFolder(db, parentOf(to));

  const dest = await getNode(db, to);
  if (dest && !!dest.is_folder !== !!src.is_folder) {
    throw new StoreError('Target exists with a different type', 409);
  }
  if (dest && dest.is_folder) {
    // Merge not supported for folders — keep it predictable.
    throw new StoreError('Target folder already exists', 409);
  }

  const subtree = await selectSubtree(db, from);
  const stmts: D1PreparedStatement[] = [];
  if (dest) { // overwrite an existing file: removed in the same transaction as the rename
    stmts.push(db.prepare('DELETE FROM chunks WHERE node_id = ?').bind(dest.id));
    stmts.push(db.prepare('DELETE FROM nodes WHERE id = ?').bind(dest.id));
  }
  for (const row of subtree) {
    const newPath = to + row.path.slice(from.length);
    const newParent = newPath === to ? normPath(parentOf(to)) : parentOf(newPath);
    const newName = newPath === to ? baseName(to) : row.name;
    stmts.push(db.prepare('UPDATE nodes SET path=?, parent_path=?, name=? WHERE id=?')
      .bind(newPath, newParent, newName, row.id));
  }
  // One transaction when it fits; very large trees are applied in slices.
  for (let i = 0; i < stmts.length; i += 400) await db.batch(stmts.slice(i, i + 400));
}

// Copy a file or a whole folder tree. With { overwrite: true } an existing
// *file* at the destination is replaced atomically; folders must be removed by
// the caller first.
export async function copyNode(db: D1Database, from: any, to: any, { overwrite = false }: { overwrite?: boolean } = {}) {
  from = assertChildPath(from);
  to = assertChildPath(to);
  if (from === to) return 0;
  if ((to + '/').startsWith(from + '/')) throw new StoreError('Cannot copy into itself', 400);
  const src = await getNode(db, from);
  if (!src) throw new StoreError('Source not found', 404);
  await mustBeFolder(db, parentOf(to));
  const dest = await getNode(db, to);
  if (dest && !!dest.is_folder !== !!src.is_folder) throw new StoreError('Target exists with a different type', 409);
  if (dest && (!overwrite || dest.is_folder)) throw new StoreError('Target already exists', 409);

  const t = now();
  const insNode = (path: string, parent: string, name: string, row: any) => db.prepare(
    'INSERT INTO nodes (path, parent_path, name, is_folder, size, mime, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(path, parent, name, row.is_folder, row.size, row.mime, row.created_at || t, t);
  const insChunks = (newPath: string, oldId: unknown) => db.prepare(
    'INSERT INTO chunks (node_id, seq, data) ' +
    'SELECT (SELECT id FROM nodes WHERE path = ?), seq, data FROM chunks WHERE node_id = ?'
  ).bind(newPath, oldId);

  // Single file replacing an existing file: stage, then swap — all in one batch.
  if (dest) {
    const stagePath = `${STAGE}/${t}-${rand()}`;
    await db.batch([
      insNode(stagePath, STAGE, baseName(to), src),
      insChunks(stagePath, src.id),
      db.prepare('DELETE FROM chunks WHERE node_id = ?').bind(dest.id),
      db.prepare('DELETE FROM nodes WHERE id = ?').bind(dest.id),
      db.prepare('UPDATE nodes SET path = ?, parent_path = ?, name = ? WHERE path = ?')
        .bind(to, normPath(parentOf(to)), baseName(to), stagePath),
    ]);
    return 1;
  }

  const subtree = await selectSubtree(db, from);
  const stmts: D1PreparedStatement[] = [];
  for (const row of subtree) {
    const newPath = to + row.path.slice(from.length);
    const newParent = newPath === to ? normPath(parentOf(to)) : parentOf(newPath);
    const newName = newPath === to ? baseName(to) : row.name;
    stmts.push(insNode(newPath, newParent as string, newName, row));
    if (!row.is_folder) stmts.push(insChunks(newPath, row.id));
  }
  // ~20 files per round trip keeps us far below the 50-queries-per-request limit.
  for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));
  return subtree.length;
}

// ── Mime sniffing (best effort by extension) ────────────────────────────────
const MIME_MAP: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', log: 'text/plain',
  html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', ts: 'text/typescript',
  json: 'application/json', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  avif: 'image/avif',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
  opus: 'audio/ogg', aac: 'audio/aac', oga: 'audio/ogg', weba: 'audio/webm',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  m4v: 'video/mp4', ogv: 'video/ogg',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export function guessMime(nameOrPath: unknown): string {
  const ext = (String(nameOrPath).split('.').pop() ?? '').toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

// ── Ranged / streamed read ──────────────────────────────────────────────────
// Reads only the chunk rows a byte range needs and streams them page by page,
// so a video seek or a large download never assembles the whole file in memory.
// When the stored chunks do not have the expected fixed layout (should not
// happen), falls back to readFile() and slices.
export async function readRangeBody(db: D1Database, node: any, range: ByteRange): Promise<ReadableStream | Uint8Array> {
  const size = Number(node.size) || 0;
  const len = range.end - range.start + 1;
  if (size === 0 || len <= 0) return new Uint8Array(0);
  const { first, last } = chunkSpan(range, CHUNK_SIZE);
  const meta: any = await db.prepare(
    'SELECT seq, length(data) AS n FROM chunks WHERE node_id = ? AND seq BETWEEN ? AND ? ORDER BY seq'
  ).bind(node.id, first, last).all();
  if (!chunkLayoutOk(meta.results, first, last, size, CHUNK_SIZE)) {
    const { bytes } = await readFile(db, node.path);
    return bytes.slice(range.start, range.end + 1);
  }
  let seq = first;
  const stream = new ReadableStream({
    async pull(controller) {
      if (seq > last) { controller.close(); return; }
      const hi = Math.min(last, seq + READ_PAGE - 1);
      const page: any = await db.prepare(
        'SELECT seq, data FROM chunks WHERE node_id = ? AND seq BETWEEN ? AND ? ORDER BY seq'
      ).bind(node.id, seq, hi).all();
      for (const row of page.results) {
        const part = new Uint8Array(row.data);
        const [from, to] = sliceInChunk(range, Number(row.seq), part.length, CHUNK_SIZE);
        if (to > from) controller.enqueue(part.subarray(from, to));
      }
      seq = hi + 1;
      if (seq > last) controller.close();
    },
  });
  const FLS = (globalThis as any).FixedLengthStream;
  return FLS ? stream.pipeThrough(new FLS(len)) : stream;
}
