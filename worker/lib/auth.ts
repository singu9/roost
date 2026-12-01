// ─────────────────────────────────────────────────────────────────────────────
// auth.ts — Unified auth: session cookies (web UI) + HTTP Basic (WebDAV)
// ─────────────────────────────────────────────────────────────────────────────

import type { D1Database } from '@cloudflare/workers-types';
import type { Context, Next } from 'hono';
import { newId, now, StoreError } from './util';

// ── Types ───────────────────────────────────────────────────────────────────
export interface Account {
  id: string;
  username: string;
  role: string;
  created_at: number;
  last_login_at: number | null;
}

export interface Session {
  id: string;
  token_hash: string;
  account_id: string;
  created_at: number;
  expires_at: number;
  user_agent: string | null;
}

export interface Env {
  DB: D1Database;        // roost-notes: accounts, sessions, settings, notes
  FILES_DB: D1Database;  // roost-files: drive nodes + chunks
  ADMIN_USERNAME: string;
  ADMIN_PASSWORD: string;
  BACKUP_ENCRYPTION_KEY?: string;
  ENABLE_MCP_OAUTH?: string;
  APP_VERSION?: string;
  DAV_CORS_ORIGINS?: string;
}

// ── Constants ───────────────────────────────────────────────────────────────
const SESSION_COOKIE_NAME = 'ka_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_CLEANUP_TTL_MS = 60 * 60 * 1000; // 1 hour (for cleanup cron)

// ── PBKDF2 password hashing ─────────────────────────────────────────────────
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_LENGTH = 32; // 256 bits
const PBKDF2_ALGORITHM = { name: 'PBKDF2', hash: 'SHA-256' };

async function deriveKey(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  return new Uint8Array(await crypto.subtle.deriveBits(
    { ...PBKDF2_ALGORITHM, salt, iterations: PBKDF2_ITERATIONS },
    keyMaterial,
    PBKDF2_KEY_LENGTH * 8
  ));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveKey(password, salt);
  // Format: iterations$salt$hash (all hex)
  return `${PBKDF2_ITERATIONS}$${[...salt].map(b => b.toString(16).padStart(2, '0')).join('')}$${[...hash].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function verifyPasswordHash(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const iterations = parseInt(parts[0], 10);
  const salt = new Uint8Array(parts[1].match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));
  const expectedHash = new Uint8Array(parts[2].match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const actualHash = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    PBKDF2_KEY_LENGTH * 8
  ));

  // Timing-safe comparison
  if (actualHash.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < actualHash.length; i++) diff |= actualHash[i] ^ expectedHash[i];
  return diff === 0;
}

// ── SHA-256 hex (kept for session tokens, not passwords) ────────────────────
async function sha256hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Timing-safe string compare ──────────────────────────────────────────────
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ── Basic Auth (for WebDAV) ────────────────────────────────────────────────
// WebDAV uses the same credentials as the web login (ADMIN_USERNAME /
// ADMIN_PASSWORD). It compares against the env values directly with a cheap
// constant-time SHA-256 check, so no PBKDF2 runs on each DAV request.

export async function checkBasicAuth(request: Request, env: Env): Promise<boolean> {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return false;
  }
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const user = decoded.slice(0, i);
  const pass = decoded.slice(i + 1);
  const [hu, hp] = await Promise.all([sha256hex(user), sha256hex(pass)]);
  if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD) return false;
  const [eu, ep] = await Promise.all([sha256hex(env.ADMIN_USERNAME), sha256hex(env.ADMIN_PASSWORD)]);
  return timingSafeEqual(hu, eu) && timingSafeEqual(hp, ep);
}

export function unauthorizedResponse(): Response {
  return new Response('401 Unauthorized', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="Roost", charset="UTF-8"',
      'content-type': 'text/plain; charset=utf-8',
    },
  });
}

// ── Session Auth (for web UI) ───────────────────────────────────────────────
export async function hashToken(token: string): Promise<string> {
  return sha256hex(token);
}

export async function createSession(db: D1Database, accountId: string, userAgent: string | null): Promise<string> {
  const rawToken = newId();
  const tokenHash = await hashToken(rawToken);
  const expiresAt = now() + SESSION_TTL_MS;
  await db.prepare(
    `INSERT INTO sessions (id, token_hash, account_id, created_at, expires_at, user_agent)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
  ).bind(newId(), tokenHash, accountId, now(), expiresAt, userAgent).run();
  return rawToken;
}

export async function resolveAccount(db: D1Database, token: string | null): Promise<Account | null> {
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const session = await db.prepare(
    `SELECT s.*, a.username, a.role, a.created_at as acc_created, a.last_login_at
     FROM sessions s
     JOIN accounts a ON s.account_id = a.id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`
  ).bind(tokenHash, now()).first<Session & { username: string; role: string; acc_created: number; last_login_at: number | null }>();
  if (!session) return null;
  return {
    id: session.account_id,
    username: session.username,
    role: session.role,
    created_at: session.acc_created,
    last_login_at: session.last_login_at,
  };
}

export async function deleteSession(db: D1Database, token: string): Promise<void> {
  const tokenHash = await hashToken(token);
  await db.prepare(`DELETE FROM sessions WHERE token_hash = ?1`).bind(tokenHash).run();
}

export async function deleteExpiredSessions(db: D1Database): Promise<number> {
  const result = await db.prepare(`DELETE FROM sessions WHERE expires_at < ?1`).bind(now()).run();
  return result.meta.changes ?? 0;
}

export async function updateLastLogin(db: D1Database, accountId: string): Promise<void> {
  await db.prepare(`UPDATE accounts SET last_login_at = ?1 WHERE id = ?2`).bind(now(), accountId).run();
}

// ── Cookie helpers ──────────────────────────────────────────────────────────
export function parseSessionCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';').map((c) => c.trim());
  for (const cookie of cookies) {
    if (cookie.startsWith(SESSION_COOKIE_NAME + '=')) {
      return cookie.slice(SESSION_COOKIE_NAME.length + 1);
    }
  }
  return null;
}

export function setSessionCookie(response: Response, token: string): void {
  const isSecure = true; // Cloudflare Workers always HTTPS
  const cookie = `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
  response.headers.append('Set-Cookie', cookie);
}

export function clearSessionCookie(response: Response): void {
  const cookie = `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  response.headers.append('Set-Cookie', cookie);
}

// Read session token from cookie (alias for parseSessionCookie)
export const readSessionToken = parseSessionCookie;

// ── Session middleware for Hono
export async function requireAuth(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const token = parseSessionCookie(c.req.header('Cookie') ?? null);
  const account = token ? await resolveAccount(c.env.DB, token) : null;
  if (!account) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('account', account);
  c.set('db', c.env.DB);
  await next();
}

// ── Admin account bootstrap ─────────────────────────────────────────────────
// Roost has one login. Its username and password come from the ADMIN_USERNAME
// and ADMIN_PASSWORD secrets. There is no default: both must be set.
export class MissingCredentialsError extends Error {
  constructor() { super('ADMIN_USERNAME and ADMIN_PASSWORD must be set as secrets on the Worker'); }
}

function requireCredentials(env: Env): { username: string; password: string } {
  const username = (env.ADMIN_USERNAME || '').trim();
  const password = env.ADMIN_PASSWORD || '';
  if (!username || !password) throw new MissingCredentialsError();
  return { username, password };
}

const ADMIN_SQL = `SELECT * FROM accounts WHERE role = 'admin' ORDER BY created_at LIMIT 1`;

export async function ensureAdminAccount(db: D1Database, env: Env): Promise<Account> {
  const { username, password } = requireCredentials(env);
  // The single admin account, whatever it is currently named. If the
  // ADMIN_USERNAME secret changed, rename it so notes and settings stay with it.
  let existing = await db.prepare(ADMIN_SQL).first<Account>();
  if (existing) {
    if (existing.username !== username) {
      await db.prepare(`UPDATE accounts SET username = ?1 WHERE id = ?2`).bind(username, existing.id).run();
      existing = { ...existing, username };
    }
    // Update password hash if ADMIN_PASSWORD was rotated
    const row = await db.prepare(`SELECT value FROM settings WHERE account_id = ?1 AND key = 'password_hash'`).bind(existing.id).first<{ value: string }>();
    if (!row || !(await verifyPasswordHash(password, row.value))) {
      const newHash = await hashPassword(password);
      await db.prepare(
        `INSERT INTO settings (account_id, key, value, updated_at)
         VALUES (?1, 'password_hash', ?2, ?3)
         ON CONFLICT(account_id, key) DO UPDATE SET value = ?2, updated_at = ?3`
      ).bind(existing.id, newHash, now()).run();
    }
    return existing;
  }
  const id = newId();
  const passwordHash = await hashPassword(password);
  const t = now();
  await db.prepare(
    `INSERT INTO accounts (id, username, role, created_at, last_login_at)
       VALUES (?1, ?2, 'admin', ?3, null)`
  ).bind(id, username, t).run();
  await db.prepare(
    `INSERT INTO settings (account_id, key, value, updated_at)
       VALUES (?1, 'password_hash', ?2, ?3)`
  ).bind(id, passwordHash, t).run();
  return { id, username, role: 'admin', created_at: t, last_login_at: null };
}

// Get admin account without re-hashing password (for WebDAV middleware)
export async function getAdminAccount(db: D1Database, env: Env): Promise<Account> {
  const { username } = requireCredentials(env);
  const existing = await db.prepare(ADMIN_SQL).first<Account>();
  if (!existing || existing.username !== username) return ensureAdminAccount(db, env);
  return existing;
}

export async function verifyPassword(db: D1Database, accountId: string, password: string): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM settings WHERE account_id = ?1 AND key = 'password_hash'`).bind(accountId).first<{ value: string }>();
  if (!row) return false;
  return verifyPasswordHash(password, row.value);
}

// ── Hono middleware types ───────────────────────────────────────────────────
export interface AppEnv {
  Variables: {
    account: Account;
    db: D1Database;
  };
  Bindings: Env;
}