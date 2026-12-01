// ─────────────────────────────────────────────────────────────────────────────
// auth.ts — Session-based auth routes
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { MissingCredentialsError, ensureAdminAccount, verifyPassword, createSession, deleteSession, setSessionCookie, clearSessionCookie, resolveAccount, readSessionToken, parseSessionCookie } from '../lib/auth';

export const authRoutes = new Hono<AppEnv>();

// ── POST /api/auth/login ────────────────────────────────────────────────────
authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { username, password } = body;
  if (!username || !password) return c.json({ error: 'Username and password required' }, 400);

  let account;
  try {
    account = await ensureAdminAccount(c.env.DB, c.env);
  } catch (err) {
    if (err instanceof MissingCredentialsError) return c.json({ error: err.message }, 500);
    throw err;
  }
  if (username !== account.username) return c.json({ error: 'Invalid credentials' }, 401);
  if (!(await verifyPassword(c.env.DB, account.id, password))) return c.json({ error: 'Invalid credentials' }, 401);

  const token = await createSession(c.env.DB, account.id, c.req.header('User-Agent') || null);
  const response = c.json({ account: { id: account.id, username: account.username, role: account.role } });
  setSessionCookie(response, token);
  return response;
});

// ── POST /api/auth/logout ───────────────────────────────────────────────────
authRoutes.post('/logout', async (c) => {
  const token = parseSessionCookie(c.req.header('Cookie') ?? null);
  if (token) await deleteSession(c.env.DB, token);
  const response = c.json({ ok: true });
  clearSessionCookie(response);
  return response;
});

// ── GET /api/auth/me ────────────────────────────────────────────────────────
authRoutes.get('/me', async (c) => {
  const token = parseSessionCookie(c.req.header('Cookie') ?? null);
  const account = token ? await resolveAccount(c.env.DB, token) : null;
  if (!account) return c.json({ error: 'unauthorized' }, 401);
  return c.json({ account: { id: account.id, username: account.username, role: account.role } });
});