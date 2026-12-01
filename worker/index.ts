// ─────────────────────────────────────────────────────────────────────────────
// index.ts — Roost Worker entry point
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv, Env } from './lib/auth';
import { authRoutes } from './routes/auth';
import { filesRoutes } from './routes/files';
import { foldersRoutes } from './routes/folders';
import { notesRoutes } from './routes/notes';
import { searchRoutes } from './routes/search';
import { tagsRoutes } from './routes/tags';
import { settingsRoutes } from './routes/settings';
import { davRoutes } from './routes/dav';
import { requireAuth, resolveAccount, readSessionToken, ensureAdminAccount, basicAuthEnabled } from './lib/auth';
import { Store } from './lib/store';
import { StoreError } from './lib/util';
import { runCleanup } from './lib/cron';

// Durable Object classes
export { SyncHub } from './do/sync-hub';
export { CredentialVault } from './do/credential-vault';

const app = new Hono<AppEnv>({ strict: false });

// ── Global security headers ─────────────────────────────────────────────────
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'DENY');
  const path = c.req.path;
  if (path.startsWith('/api/') || path.startsWith('/dav/') || path.startsWith('/oauth/') || path.startsWith('/mcp') || path.startsWith('/sync/')) {
    c.header('Cache-Control', 'no-store');
  }
});

// ── Health check ────────────────────────────────────────────────────────────
app.get('/api/health', (c) =>
  c.json({ ok: true, app: 'roost', version: c.env.APP_VERSION ?? 'dev', time: Date.now() })
);

// ── Auth routes (session-based) ─────────────────────────────────────────────
app.route('/api/auth', authRoutes);

// ── API routes (require session auth) ───────────────────────────────────────
app.route('/api/files', filesRoutes);
app.route('/api/folders', foldersRoutes);
app.route('/api/notes', notesRoutes);
app.route('/api/search', searchRoutes);
app.route('/api/tags', tagsRoutes);
app.route('/api/settings', settingsRoutes);

// ── WebDAV routes (Basic auth or public) ────────────────────────────────────
app.route('/dav', davRoutes);

// ── 404 / Error handling ────────────────────────────────────────────────────
app.notFound((c) => c.json({ error: 'not_found', path: new URL(c.req.url).pathname }, 404));

app.onError((err, c) => {
  if (err instanceof StoreError) return c.json({ error: err.message }, err.status as any);
  console.error('roost_worker_error', JSON.stringify({ message: err.message, path: c.req.path }));
  return c.json({ error: 'internal_error' }, 500);
});

// ── Exported handler ────────────────────────────────────────────────────────
export default {
  fetch: async (request: Request, env: Env, ctx: ExecutionContext) => {
    // Ensure admin account exists on first request
    // This is lazy-initialized in auth routes, but we can also do it here for safety
    return app.fetch(request, env, ctx);
  },

  scheduled: async (_event: ScheduledController, env: Env, ctx: ExecutionContext) => {
    // Housekeeping runs on every cron trigger
    ctx.waitUntil(runCleanup(env));
  },
} satisfies ExportedHandler<Env>;