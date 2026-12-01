// ─────────────────────────────────────────────────────────────────────────────
// tags.ts — Tags API
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store, StoreError } from '../lib/store';

export const tagsRoutes = new Hono<AppEnv>();
tagsRoutes.use('*', requireAuth);

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// ── GET /api/tags — list tags ───────────────────────────────────────────────
tagsRoutes.get('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const tags = await store.listTags();
  return json({ tags });
});

// ── POST /api/tags — create tag (or get existing) ───────────────────────────
tagsRoutes.post('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const name = body.name?.trim().toLowerCase();
  if (!name) return json({ error: 'Name required' }, 400);
  try {
    const id = await store.getOrCreateTag(name);
    return json({ id, name }, 201);
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── PUT /api/notes/:id/tags — set note tags ─────────────────────────────────
tagsRoutes.put('/notes/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const tags = Array.isArray(body.tags) ? body.tags.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean) : [];
  try {
    await store.setNoteTags(c.req.param('id'), tags);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});