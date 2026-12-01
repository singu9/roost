// ─────────────────────────────────────────────────────────────────────────────
// util.ts — Shared utilities (IDs, timestamps, path helpers)
// ─────────────────────────────────────────────────────────────────────────────

export function newId(): string {
  return crypto.randomUUID();
}

export function now(): number {
  return Date.now();
}

// ── Path helpers ────────────────────────────────────────────────────────────
export function normPath(p: string | null | undefined): string {
  if (p === null || p === undefined) return '/';
  p = String(p).replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

export function parentOf(p: string): string | null {
  p = normPath(p);
  if (p === '/') return null;
  const i = p.lastIndexOf('/');
  return i === 0 ? '/' : p.slice(0, i);
}

export function baseName(p: string): string {
  p = normPath(p);
  if (p === '/') return '';
  return p.slice(p.lastIndexOf('/') + 1);
}

export function joinPath(parent: string, name: string): string {
  parent = normPath(parent);
  return parent === '/' ? '/' + name : parent + '/' + name;
}

const NAME_RE = /[\/\x00-\x1f]/;
export function assertName(name: string): string {
  name = String(name ?? '').trim();
  if (!name || name === '.' || name === '..' || NAME_RE.test(name) || name.length > 255) {
    throw new StoreError('Invalid name', 400);
  }
  return name;
}

export function assertChildPath(path: string): string {
  path = normPath(path);
  if (path === '/') throw new StoreError('Reserved path', 400);
  if (path.length > 1024) throw new StoreError('Path too long', 400);
  assertName(baseName(path));
  return path;
}

export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

// ── MIME type guessing ──────────────────────────────────────────────────────
const MIME_MAP: Record<string, string> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.js': 'application/javascript',
  '.ts': 'application/typescript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
};

export function guessMime(path: string): string {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

// ── StoreError (re-exported from store.ts for convenience) ─────────────────
export class StoreError extends Error {
  constructor(public message: string, public status: number = 400) {
    super(message);
    this.name = 'StoreError';
  }
}