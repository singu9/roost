// ─────────────────────────────────────────────────────────────────────────────
// files.ts — REST API for file operations (unified drive + notes attachments)
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store, MAX_FILE_SIZE, StoreError } from '../lib/store';
import { normPath, assertChildPath, parentOf, baseName } from '../lib/util';

export const filesRoutes = new Hono<AppEnv>();
filesRoutes.use('*', requireAuth);

// ── Helpers ─────────────────────────────────────────────────────────────────
function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function itemDto(row: any) {
  return {
    name: row.name,
    path: row.path,
    type: row.is_folder ? 'folder' : 'file',
    size: row.size,
    mime: row.mime,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ── GET /api/files?path= — folder listing ───────────────────────────────────
filesRoutes.get('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const path = normPath(c.req.query('path') || '/');
  const node = await store.getNode(path);
  if (!node) return json({ error: 'Folder not found' }, 404);
  if (!node.is_folder) return json({ error: 'Not a folder' }, 400);
  const children = await store.listChildren(path);
  return json({ path, items: children.map(itemDto) });
});

// ── GET /api/files/dirs — all folders (for move dialog) ─────────────────────
filesRoutes.get('/dirs', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  return json({ folders: await store.listAllDavFolders() });
});

// ── GET /api/files/usage — storage stats ────────────────────────────────────
filesRoutes.get('/usage', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  return json(await store.getUsage());
});

// ── GET /api/files/download?path= — file download ───────────────────────────
filesRoutes.get('/download', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const path = assertChildPath(c.req.query('path') || '');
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
      },
    });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/mkdir — create folder ───────────────────────────────────
filesRoutes.post('/mkdir', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const path = assertChildPath(body.path);
  try {
    await store.createFolder(path);
    return json({ ok: true, path });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/upload-init — begin chunked upload ──────────────────────
filesRoutes.post('/upload-init', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const path = assertChildPath(body.path);
  const size = Number(body.size) || 0;
  if (size > MAX_FILE_SIZE) return json({ error: 'Max file size is 50 MB' }, 413);
  try {
    const id = await store.initFile(path, body.mime, size);
    return json({ ok: true, id });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/upload-piece?id=&seq= — store one chunk ─────────────────
filesRoutes.post('/upload-piece', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const id = Number(c.req.query('id'));
  const seq = Number(c.req.query('seq'));
  if (!Number.isInteger(id) || !Number.isInteger(seq)) {
    return json({ error: 'Bad id/seq' }, 400);
  }
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (!buf.byteLength) return json({ error: 'Empty chunk' }, 400);
  try {
    await store.putPiece(id, seq, buf);
    return json({ ok: true, received: buf.byteLength });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/upload-finish — verify + finalize ───────────────────────
filesRoutes.post('/upload-finish', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const id = Number(body.id);
  const size = Number(body.size) || 0;
  if (!Number.isInteger(id)) return json({ error: 'Bad id' }, 400);
  if (size > MAX_FILE_SIZE) return json({ error: 'Max file size is 50 MB' }, 413);
  try {
    const bytes = await store.finishFile(id, size);
    return json({ ok: true, size: bytes });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/delete — delete file/folder ─────────────────────────────
filesRoutes.post('/delete', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const path = assertChildPath(body.path);
  try {
    await store.deleteNode(path);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/move — move/rename ──────────────────────────────────────
filesRoutes.post('/move', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const from = normPath(body.from);
  const to = normPath(body.to);
  if (!from || !to || from === '/' || to === '/') {
    return json({ error: 'Invalid paths' }, 400);
  }
  try {
    await store.moveNode(from, to);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/files/copy — copy ─────────────────────────────────────────────
filesRoutes.post('/copy', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const from = normPath(body.from);
  const to = normPath(body.to);
  if (!from || !to || from === '/' || to === '/') {
    return json({ error: 'Invalid paths' }, 400);
  }
  try {
    await store.copyNode(from, to);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});