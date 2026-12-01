import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Account } from "./session";
import {
  createSession,
  destroySession,
  readSessionToken,
  resolveAccount,
  sessionCookieHeader,
  SESSION_TTL_DAYS,
} from "./session";
import { newId, now, safeEqualSecret } from "./util";
import { seedStarterNotes } from "./seed";
import { clearLoginFailures, loginRetryAfter, recordLoginFailure } from "./ratelimit";

export type AppEnv = {
  Bindings: Env;
  Variables: { account: Account };
};

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const account = await resolveAccount(c.env.DB, readSessionToken(c));
  if (!account) return c.json({ error: "unauthorized" }, 401);
  c.set("account", account);
  await next();
});

export async function loadSettings(db: D1Database, accountId: string): Promise<Record<string, string>> {
  const { results } = await db
    .prepare(`SELECT key, value FROM settings WHERE account_id = ?1`)
    .bind(accountId)
    .all<{ key: string; value: string }>();
  const out: Record<string, string> = {};
  for (const row of results ?? []) out[row.key] = row.value;
  return out;
}

export const authRoutes = new Hono<AppEnv>();

/**
 * The single admin login comes ONLY from the ADMIN_USERNAME and ADMIN_PASSWORD Worker secrets.
 * There is no default for either: if one is missing the login (and WebDAV) answer 500.
 */
export function adminCredentials(env: Env): { user: string; pass: string } | { missing: string[] } {
  const e = env as Env & { ADMIN_USERNAME?: string; ADMIN_PASSWORD?: string };
  const user = (e.ADMIN_USERNAME ?? "").trim();
  const pass = e.ADMIN_PASSWORD ?? "";
  const missing: string[] = [];
  if (!user) missing.push("ADMIN_USERNAME");
  if (!pass) missing.push("ADMIN_PASSWORD");
  return missing.length ? { missing } : { user, pass };
}

export function misconfiguredDetail(missing: string[]): string {
  return `${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set. Add ${missing.length > 1 ? "them" : "it"} as a Secret on the Worker (Settings → Variables and Secrets).`;
}

/**
 * Find (or create) the sole admin account. Looked up as "the only account", not by name, so changing
 * ADMIN_USERNAME renames the existing account and keeps all its data.
 */
export async function ensureAdminAccount(db: D1Database, adminUser: string, ts: number): Promise<{ account: Account; seeded: boolean }> {
  let account = await db
    .prepare(`SELECT id, username, role FROM accounts ORDER BY created_at ASC LIMIT 1`)
    .first<Account>();
  if (!account) {
    // First successful login creates the sole admin account and seeds the two
    // standard starter notes (Traditional Chinese + English).
    const id = newId();
    await db
      .prepare(`INSERT INTO accounts (id, username, role, created_at, last_login_at) VALUES (?1, ?2, 'admin', ?3, ?3)`)
      .bind(id, adminUser, ts)
      .run();
    await seedStarterNotes(db, id, ts);
    return { account: { id, username: adminUser, role: "admin" }, seeded: true };
  }
  if (account.username !== adminUser) {
    await db.prepare(`UPDATE accounts SET username = ?2 WHERE id = ?1`).bind(account.id, adminUser).run();
    account = { ...account, username: adminUser };
  }
  return { account, seeded: false };
}

authRoutes.post("/login", async (c) => {
  const creds = adminCredentials(c.env);
  if ("missing" in creds) {
    return c.json({ error: "server_misconfigured", detail: misconfiguredDetail(creds.missing) }, 500);
  }
  const adminUser = creds.user;
  const adminPass = creds.pass;

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  const { username, password } = (body ?? {}) as { username?: unknown; password?: unknown };
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    return c.json({ error: "missing_credentials" }, 400);
  }

  const db = c.env.DB;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const retryAfter = await loginRetryAfter(db, ip, now());
  if (retryAfter > 0) {
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "too_many_attempts", retry_after: retryAfter }, 429);
  }

  const okUser = await safeEqualSecret(username.trim(), adminUser);
  const okPass = await safeEqualSecret(password, adminPass);
  if (!okUser || !okPass) {
    await recordLoginFailure(db, ip, now());
    return c.json({ error: "invalid_credentials" }, 401);
  }
  await clearLoginFailures(db, ip);

  const ts = now();
  const { account, seeded } = await ensureAdminAccount(db, adminUser, ts);
  if (!seeded) await db.prepare(`UPDATE accounts SET last_login_at = ?2 WHERE id = ?1`).bind(account.id, ts).run();

  const token = await createSession(db, account.id, c.req.header("user-agent") ?? null);
  const hostname = new URL(c.req.url).hostname;
  c.header("Set-Cookie", sessionCookieHeader(hostname, token, SESSION_TTL_DAYS * 24 * 60 * 60));

  const settings = await loadSettings(db, account.id);
  return c.json({ account, settings, seeded });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c.env.DB, readSessionToken(c));
  const hostname = new URL(c.req.url).hostname;
  c.header("Set-Cookie", sessionCookieHeader(hostname, "", 0));
  return c.json({ ok: true });
});

authRoutes.get("/me", requireAuth, async (c) => {
  const account = c.get("account");
  const settings = await loadSettings(c.env.DB, account.id);
  return c.json({ account, settings });
});
