// ─────────────────────────────────────────────────────────────────────────────
// dav.ts — WebDAV server (RFC 4918 subset)
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { basicAuthEnabled, checkBasicAuth, unauthorizedResponse } from '../lib/auth';
import { Store, CHUNK_SIZE, CHUNKS_PER_PIECE, PIECE_MAX, MAX_FILE_SIZE, StoreError } from '../lib/store';
import { normPath, parentOf, baseName, joinPath, assertChildPath } from '../lib/util';

export const davRoutes = new Hono<AppEnv>();

// ── Middleware: Basic auth for WebDAV ───────────────────────────────────────
davRoutes.use('*', async (c, next) => {
  const env = c.env;
  if (basicAuthEnabled(env)) {
    const ok = await checkBasicAuth(c.req.raw, env);
    if (!ok) return unauthorizedResponse();
  }
  await next();
});

// Set account from basic auth if available (for single-user mode)
// Use the actual admin account so WebDAV files and web UI files live in the same drive
// This middleware only looks up the account - does NOT re-hash the password
davRoutes.use('*', async (c, next) => {
  if (basicAuthEnabled(c.env)) {
    const { getAdminAccount } = await import('../lib/auth');
    const adminAccount = await getAdminAccount(c.env.DB, c.env);
    c.set('account', adminAccount);
  }
  await next();
});

// ── CORS headers for browser WebDAV clients ─────────────────────────────────
davRoutes.use('*', async (c, next) => {
  await next();
  const origin = c.req.header('Origin');
  const corsOrigins = (c.env.DAV_CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && (corsOrigins.includes('*') || corsOrigins.includes(origin))) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
    c.header('Access-Control-Allow-Methods', 'OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, DELETE, MOVE, COPY, MKCOL, LOCK, UNLOCK');
    c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Depth, Destination, Overwrite, If-Match, If-None-Match, Lock-Token, Timeout, Content-Length, Content-Range, Range');
    c.header('Access-Control-Expose-Headers', 'DAV, Content-Length, Content-Range, ETag');
  }
  c.header('DAV', '1, 2, <http://apache.org/dav/propset/fs/1>');
});

// ── OPTIONS ─────────────────────────────────────────────────────────────────
davRoutes.options('*', (c) => {
  return new Response(null, { status: 200 });
});

// ── Helpers ─────────────────────────────────────────────────────────────────
function davError(status: number, message: string): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

function formatDate(ms: number): string {
  return new Date(ms).toUTCString();
}

function davHref(path: string, isFolder: boolean): string {
  const fullPath = path.startsWith('/') ? path : '/' + path;
  let href = '/dav' + (fullPath === '/' ? '/' : fullPath);
  if (isFolder && !href.endsWith('/')) href += '/';
  return href.split('/').map(encodeURIComponent).join('/');
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function propfindXml(path: string, props: Record<string, string>, isFolder = false): string {
  const propElems = Object.entries(props).map(([k, v]) => `<D:${k}>${v}</D:${k}>`).join('');
  return `<D:response><D:href>${davHref(path, isFolder)}</D:href><D:propstat><D:prop>${propElems}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function nodeToProps(node: any, baseUrl: string): Record<string, string> {
  const isFolder = node.is_folder === 1;
  // Ensure path starts with / for proper href
  const fullPath = node.path.startsWith('/') ? node.path : '/' + node.path;
  const href = baseUrl + encodeURI(fullPath);
  return {
    'resourcetype': isFolder ? '<D:collection/>' : '',
    'getcontentlength': isFolder ? '' : String(node.size),
    'getcontenttype': isFolder ? '' : (node.mime || 'application/octet-stream'),
    'creationdate': formatDate(node.created_at),
    'getlastmodified': formatDate(node.updated_at),
    'displayname': xmlEscape(node.name || '/'),
    // Don't include href in props - it's in the response element
  };
}

// Helper to create typed route handlers for non-standard methods
function davHandler(method: string, path: string, handler: (c: any) => Promise<Response>) {
  return davRoutes.on(method as any, path, handler);
}

// ── PROPFIND ────────────────────────────────────────────────────────────────
davHandler('PROPFIND', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  // Strip /dav prefix from path
  const rawPath = c.req.path;
  const path = normPath(rawPath.replace(/^\/dav/, '') || '/');
  const depth = c.req.header('Depth') || '1';
  const node = await store.getNode(path);
  if (!node) return davError(404, 'Not found');
  if (!node.is_folder && depth !== '0') return davError(400, 'Depth not supported for files');

  const baseUrl = new URL(c.req.url).origin + '/dav';
  let xml = '';

  if (depth === '0') {
    xml = propfindXml(path, nodeToProps(node, baseUrl), node.is_folder === 1);
  } else {
    xml = propfindXml(path, nodeToProps(node, baseUrl), node.is_folder === 1);
    const children = await store.listChildren(path);
    for (const child of children) {
      xml += propfindXml(child.path, nodeToProps(child, baseUrl), child.is_folder === 1);
    }
  }

  const response = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${xml}</D:multistatus>`;
  return new Response(response, {
    status: 207,
    headers: { 'content-type': 'application/xml; charset=utf-8' },
  });
});

// ── GET ───────────────────────────────────────────────────────────────────
davHandler('GET', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const path = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  try {
    const { node, bytes } = await store.readFile(path);
    const fname = encodeURIComponent(node.name);
    return new Response(bytes, {
      headers: {
        'content-type': node.mime || 'application/octet-stream',
        'content-length': String(bytes.byteLength),
        'content-disposition': `inline; filename*=UTF-8''${fname}`,
        'cache-control': 'private, no-cache',
        'etag': `"${node.size}-${node.updated_at}"`,
        'accept-ranges': 'bytes',
      },
    });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── HEAD ────────────────────────────────────────────────────────────────────
davHandler('HEAD', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const path = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  try {
    const node = await store.getNode(path);
    if (!node || node.is_folder) return davError(404, 'Not found');
    return new Response(null, {
      headers: {
        'content-type': node.mime || 'application/octet-stream',
        'content-length': String(node.size),
        'etag': `"${node.size}-${node.updated_at}"`,
        'accept-ranges': 'bytes',
      },
    });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── PUT (upload) — chunked via upload-init/upload-piece/upload-finish ───────
// For WebDAV clients that send full file in one PUT, we stream to chunks
davHandler('PUT', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const path = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  if (path === '/') return davError(405, 'Cannot write to root');

  const contentLength = c.req.header('Content-Length');
  const size = contentLength ? parseInt(contentLength, 10) : 0;
  if (size > MAX_FILE_SIZE) return davError(413, 'File too large');

  try {
    await store.mkdirp(parentOf(path)!);
    const nodeId = await store.initFile(path, c.req.header('Content-Type') || '', size);

    // Read body as stream and chunk it
    const reader = c.req.raw.body?.getReader();
    if (!reader) return davError(400, 'No body');

    let pieceSeq = 0;
    let buffer = new Uint8Array(0);
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        const newBuffer = new Uint8Array(buffer.length + value.length);
        newBuffer.set(buffer);
        newBuffer.set(value, buffer.length);
        buffer = newBuffer;
      }
      while (buffer.length >= PIECE_MAX || (done && buffer.length > 0)) {
        const piece = buffer.slice(0, Math.min(PIECE_MAX, buffer.length));
        buffer = buffer.slice(piece.length);
        await store.putPiece(nodeId, pieceSeq, piece);
        pieceSeq++;
      }
      if (done) break;
    }

    await store.finishFile(nodeId, size);
    return new Response(null, { status: 201, headers: { 'ETag': `"${size}-${Date.now()}"` } });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── MKCOL (create folder) ───────────────────────────────────────────────────
davHandler('MKCOL', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const path = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  if (path === '/') return davError(405, 'Cannot create root');
  try {
    await store.createFolder(path);
    return new Response(null, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── DELETE ──────────────────────────────────────────────────────────────────
davHandler('DELETE', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const path = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  if (path === '/') return davError(405, 'Cannot delete root');
  try {
    await store.deleteNode(path);
    return new Response(null, { status: 204 });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── MOVE ────────────────────────────────────────────────────────────────────
davHandler('MOVE', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const fromPath = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  const destHeader = c.req.header('Destination');
  const overwrite = c.req.header('Overwrite') !== 'F';
  if (!destHeader) return davError(400, 'Destination header required');

  let toPath: string;
  try {
    const destUrl = new URL(destHeader);
    toPath = normPath(destUrl.pathname.replace(/^\/dav/, '') || '/');
  } catch {
    return davError(400, 'Invalid Destination header');
  }

  if (fromPath === '/') return davError(405, 'Cannot move root');
  if (toPath === '/') return davError(405, 'Cannot move to root');
  if (fromPath === toPath) return davError(409, 'Source and destination are the same');

  try {
    const fromNode = await store.getNode(fromPath);
    if (!fromNode) return davError(404, 'Source not found');
    const toNode = await store.getNode(toPath);
    if (toNode && !overwrite) return davError(412, 'Destination exists (Overwrite: F)');

    await store.moveNode(fromPath, toPath);
    return new Response(null, { status: toNode ? 204 : 201 });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── COPY ────────────────────────────────────────────────────────────────────
davHandler('COPY', '/*', async (c) => {
  const store = new Store(c.env.DB, c.get('account')?.id || 'dav');
  const fromPath = normPath(c.req.path.replace(/^\/dav/, '') || '/');
  const destHeader = c.req.header('Destination');
  const overwrite = c.req.header('Overwrite') !== 'F';
  if (!destHeader) return davError(400, 'Destination header required');

  let toPath: string;
  try {
    const destUrl = new URL(destHeader);
    toPath = normPath(destUrl.pathname.replace(/^\/dav/, '') || '/');
  } catch {
    return davError(400, 'Invalid Destination header');
  }

  if (fromPath === '/') return davError(405, 'Cannot copy root');
  if (toPath === '/') return davError(405, 'Cannot copy to root');
  if (fromPath === toPath) return davError(409, 'Source and destination are the same');

  try {
    const fromNode = await store.getNode(fromPath);
    if (!fromNode) return davError(404, 'Source not found');
    const toNode = await store.getNode(toPath);
    if (toNode && !overwrite) return davError(412, 'Destination exists (Overwrite: F)');

    await store.copyNode(fromPath, toPath);
    return new Response(null, { status: toNode ? 204 : 201 });
  } catch (err: unknown) {
    if (err instanceof StoreError) return davError(err.status, err.message);
    throw err;
  }
});

// ── LOCK / UNLOCK (stateless stubs) ─────────────────────────────────────────
davHandler('LOCK', '/*', async (c) => {
  // Stateless lock stub - return a fake lock token
  const lockToken = 'opaquelocktoken:' + crypto.randomUUID();
  const xml = `<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktoken><D:href>${lockToken}</D:href></D:locktoken><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>Infinity</D:depth><D:owner><D:href>WebDAV Client</D:href></D:owner><D:timeout>Second-3600</D:timeout></D:activelock></D:lockdiscovery></D:prop>`;
  return new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml; charset=utf-8', 'Lock-Token': `<${lockToken}>` },
  });
});

davHandler('UNLOCK', '/*', async (c) => {
  // Stateless - just accept
  return new Response(null, { status: 204 });
});

// ── PROPPATCH (no-op success) ───────────────────────────────────────────────
davHandler('PROPPATCH', '/*', async (c) => {
  const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${encodeURI(c.req.path)}</D:href><D:propstat><D:prop><D:displayname/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;
  return new Response(xml, {
    status: 207,
    headers: { 'content-type': 'application/xml; charset=utf-8' },
  });
});