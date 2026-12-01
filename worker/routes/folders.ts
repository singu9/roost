// ─────────────────────────────────────────────────────────────────────────────
// folders.ts — REST API for folder operations (unified drive + notes folders)
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store, StoreError } from '../lib/store';

export const foldersRoutes = new Hono<AppEnv>();
foldersRoutes.use('*', requireAuth);

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// ── GET /api/folders — list folders (tree or flat) ──────────────────────────
foldersRoutes.get('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const flat = c.req.query('flat') === 'true';
  const isDav = c.req.query('dav') !== 'false'; // default true for drive view

  if (flat) {
    let sql = 'SELECT * FROM folders WHERE account_id = ?1';
    const params: any[] = [c.get('account').id];
    if (isDav) { sql += ' AND is_dav = 1'; }
    sql += ' ORDER BY path';
    const { results } = await c.env.DB.prepare(sql).bind(...params).all();
    return json({ folders: results ?? [] });
  }

  // Tree structure
  const { results: roots } = await c.env.DB.prepare(
    'SELECT * FROM folders WHERE account_id = ?1 AND parent_id IS NULL' + (isDav ? ' AND is_dav = 1' : '') + ' ORDER BY sort_order, name'
  ).bind(c.get('account').id).all<{ id: string; name: string; path: string; parent_id: string | null; is_dav: number; sort_order: number; created_at: number; updated_at: number; account_id: string }>();

  async function buildTree(parentId: string | null): Promise<any[]> {
    const { results } = await c.env.DB.prepare(
      'SELECT * FROM folders WHERE account_id = ?1 AND parent_id = ?2' + (isDav ? ' AND is_dav = 1' : '') + ' ORDER BY sort_order, name'
    ).bind(c.get('account').id, parentId).all<{ id: string; name: string; path: string; parent_id: string | null; is_dav: number; sort_order: number; created_at: number; updated_at: number; account_id: string }>();
    const tree = [];
    for (const folder of results ?? []) {
      tree.push({ ...folder, children: await buildTree(folder.id) });
    }
    return tree;
  }

  const tree = [];
  for (const root of roots ?? []) {
    tree.push({ ...root, children: await buildTree(root.id) });
  }
  return json({ folders: tree });
});

// ── GET /api/folders/:id — get single folder ────────────────────────────────
foldersRoutes.get('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const folder = await store.getFolderById(c.req.param('id'));
  if (!folder) return json({ error: 'Not found' }, 404);
  return json({ folder });
});

// ── POST /api/folders — create folder ───────────────────────────────────────
foldersRoutes.post('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const { name, parent_id, is_dav = true } = body;
  if (!name) return json({ error: 'Name required' }, 400);

  let path: string;
  if (parent_id) {
    const parent = await store.getFolderById(parent_id);
    if (!parent) return json({ error: 'Parent not found' }, 404);
    path = parent.path === '/' ? '/' + name : parent.path + '/' + name;
  } else {
    path = '/' + name;
  }

  try {
    const id = await store.createFolder(path, is_dav);
    return json({ ok: true, id, path }, 201);
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── PATCH /api/folders/:id — rename/move ────────────────────────────────────
foldersRoutes.patch('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const id = c.req.param('id');

  if (body.name !== undefined) {
    try {
      await store.renameFolder(id, body.name);
    } catch (err) {
      if (err instanceof StoreError) return json({ error: err.message }, err.status);
      throw err;
    }
  }

  if (body.parent_id !== undefined) {
    try {
      await store.moveFolder(id, body.parent_id || null);
    } catch (err) {
      if (err instanceof StoreError) return json({ error: err.message }, err.status);
      throw err;
    }
  }

  const folder = await store.getFolderById(id);
  return json({ folder });
});

// ── DELETE /api/folders/:id — delete folder ─────────────────────────────────
foldersRoutes.delete('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const id = c.req.param('id');
  const recursive = c.req.query('recursive') === 'true';

  try {
    await store.deleteFolder(id, recursive);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});