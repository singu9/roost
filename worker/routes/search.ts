// ─────────────────────────────────────────────────────────────────────────────
// search.ts — FTS5 search API
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store } from '../lib/store';

export const searchRoutes = new Hono<AppEnv>();
searchRoutes.use('*', requireAuth);

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// ── GET /api/search?q= — full-text search ───────────────────────────────────
searchRoutes.get('/search', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const query = c.req.query('q') || '';
  const limit = Math.min(Number(c.req.query('limit')) || 50, 200);
  if (!query.trim()) return json({ results: [] });
  const results = await store.searchNotes(query, limit);
  return json({ results, query });
});