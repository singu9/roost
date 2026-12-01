// ─────────────────────────────────────────────────────────────────────────────
// settings.ts — Per-account settings API
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store, StoreError } from '../lib/store';

export const settingsRoutes = new Hono<AppEnv>();
settingsRoutes.use('*', requireAuth);

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// ── GET /api/settings — get all settings (excluding sensitive ones) ──────────
settingsRoutes.get('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const settings = await store.getSettings();
  // Filter out sensitive settings
  const { password_hash, ...safeSettings } = settings;
  return json({ settings: safeSettings });
});

// ── PUT /api/settings — update multiple settings ────────────────────────────
settingsRoutes.put('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === 'string') {
      await store.setSetting(key, value);
    }
  }
  const settings = await store.getSettings();
  return json({ settings });
});

// ── PATCH /api/settings/:key — update single setting ────────────────────────
settingsRoutes.patch('/:key', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const value = String(body.value ?? '');
  try {
    await store.setSetting(c.req.param('key'), value);
    const settings = await store.getSettings();
    return json({ settings });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});