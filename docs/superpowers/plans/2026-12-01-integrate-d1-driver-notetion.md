# Integrate d1-driver and Notetion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge d1-driver (Cloudflare D1 WebDAV drive) and Notetion (private markdown notepad) into a single Cloudflare Worker application that provides both a WebDAV file drive and a markdown notepad, using D1 for all storage (eliminating KV dependency).

**Architecture:** Single Cloudflare Worker (Hono-based like Notetion) with:
- Unified D1 schema combining nodes/chunks (d1-driver) + accounts/notes/folders/tags (Notetion)
- WebDAV endpoints at `/dav/*` (from d1-driver)
- REST API endpoints at `/api/*` (from both, unified)
- Session-based auth (from Notetion) + optional Basic auth for WebDAV (from d1-driver)
- Static assets served via Vite/Cloudflare Workers Assets

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1, Vite, Preact, CodeMirror 6, wrangler

**Spec:** This plan implements the integration of two repos into **siung9/roost**:
- https://github.com/heartnathan/d1-driver (Cloudflare D1 WebDAV drive)
- https://github.com/transfermer/Notetion (Private markdown notepad on Cloudflare Workers)

## Global Constraints
- Single Worker deployment (not Pages)
- D1 only for storage — no KV namespace needed
- All file chunks stored in D1 `chunks` table (512 KiB per row)
- WebDAV at `/dav/*` must work with standard clients (Finder, Explorer, rclone, Cyberduck)
- Notepad UI at `/` with CodeMirror 6 editor
- Session-based auth (cookies) for web UI; HTTP Basic auth for WebDAV
- MIT license preserved
- Node ≥ 18, TypeScript strict mode

## Review Focus
1. **WebDAV + Session auth coexistence** — WebDAV clients send Basic auth; web UI sends cookies. Both must work on same `/dav/*` and `/api/*` paths without conflicts.
2. **Large file uploads** — d1-driver chunks at 4 MB pieces (8×512 KiB); Worker CPU limit 10 ms (free plan). Must stream without buffering entire file in memory.
3. **Schema migration** — Existing d1-driver users have `nodes`/`chunks` tables; Notetion users have `accounts`/`notes`/`folders`/`tags`/`settings`/`sessions`/`note_versions`/`files`. Migration must handle both.
4. **Concurrent edits** — Notetion uses optimistic concurrency (`version` column); d1-driver uses atomic chunk swaps. Both patterns must work together.
5. **Auth migration** — d1-driver uses optional Basic auth (single user); Notetion uses session cookies with single admin. Unified auth must support both models.

---

### Task 1: Project Setup & Configuration

**Files:**
- Create: `package.json` (merged dependencies)
- Create: `wrangler.jsonc` (Worker config with D1, no KV)
- Create: `tsconfig.json` (merged from Notetion)
- Create: `vite.config.ts` (from Notetion, adjusted for Worker)
- Create: `.dev.vars.example` (from Notetion, add d1-driver vars)
- Modify: `.gitignore` (merged)
- Create: `README.md` (integrated documentation)

**Interfaces:**
- Consumes: none
- Produces: Build config, type definitions, environment schema

- [ ] **Step 1: Write `package.json` with merged dependencies**
  - Dependencies: `hono`, `preact`, `@preact/signals`, `codemirror` packages, `markdown-it`, `prismjs`, `katex`, `wrangler` (dev), `@cloudflare/vite-plugin` (dev), `typescript` (dev), `@cloudflare/workers-types` (dev), `@preact/preset-vite` (dev)
  - Scripts: `dev`, `build`, `preview`, `deploy`, `types`, `typecheck`, `db:migrate:local`, `db:reset:local`, `test`

- [ ] **Step 2: Write `wrangler.jsonc`**
  - Name: `roost`
  - Compatibility date: `2026-10-24`
  - Main: `./worker/index.ts`
  - Assets: SPA fallback + Worker-first for `/api/*`, `/dav/*`, `/s/*`, `/oauth/*`, `/mcp*`, `/sync/*`, `/.well-known/*`
  - D1 binding: `DB` with migrations_dir `migrations`
  - Vars: `ADMIN_USERNAME`, `APP_VERSION`, `ENABLE_MCP_OAUTH`, `DAV_CORS_ORIGINS`, `MAX_FILE_SIZE`
  - No KV namespaces
  - Durable Objects: `SyncHub`, `CredentialVault` (from Notetion)
  - AI binding (optional)
  - Queue: `embedding-queue` (optional)
  - Cron triggers: from Notetion

- [ ] **Step 3: Write `tsconfig.json` and `vite.config.ts`**
  - Extend Notetion's configs, ensure Worker entry point works

- [ ] **Step 4: Write `.dev.vars.example`**
  - `ADMIN_USERNAME=admin`
  - `ADMIN_PASSWORD=notetion-local-dev`
  - `AUTH_USER=` (optional Basic auth user for WebDAV)
  - `AUTH_PASSWORD=` (optional Basic auth password for WebDAV)
  - `DAV_CORS_ORIGINS=*`
  - `MAX_FILE_SIZE=52428800`
  - `BACKUP_ENCRYPTION_KEY=` (for Notetion backups)

- [ ] **Step 5: Run `npm install` and verify `npm run types` works**
  - Run: `npm install && npm run types`
  - Expected: `worker-configuration.d.ts` generated

---

### Task 2: Unified D1 Schema & Migrations

**Files:**
- Create: `migrations/0001_init.sql` (unified schema)
- Create: `migrations/0002_d1_driver_compat.sql` (compat layer for d1-driver API)
- Create: `migrations/0003_notetion_m9.sql` (remaining Notetion M1-M9 tables)

**Interfaces:**
- Consumes: Task 1 config
- Produces: D1 schema for all subsequent tasks

- [ ] **Step 1: Write `migrations/0001_init.sql` — Core unified schema**
  ```sql
  -- Accounts & sessions (Notetion)
  CREATE TABLE accounts (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, role TEXT NOT NULL DEFAULT 'admin', created_at INTEGER NOT NULL, last_login_at INTEGER);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, user_agent TEXT);
  CREATE INDEX idx_sessions_account ON sessions(account_id);
  CREATE INDEX idx_sessions_expires ON sessions(expires_at);

  -- Folders (unified: Notetion folders + d1-driver directories)
  CREATE TABLE folders (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, parent_id TEXT REFERENCES folders(id) ON DELETE SET NULL, name TEXT NOT NULL, path TEXT NOT NULL, sort_order REAL NOT NULL DEFAULT 0, is_dav INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX idx_folders_account_path ON folders(account_id, path);
  CREATE INDEX idx_folders_account_parent ON folders(account_id, parent_id, sort_order);

  -- Nodes (d1-driver files + folders, unified with folders table via path)
  CREATE TABLE nodes (id INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE, path TEXT NOT NULL, name TEXT NOT NULL, is_folder INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, mime TEXT NOT NULL DEFAULT 'application/octet-stream', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX idx_nodes_account_path ON nodes(account_id, path);
  CREATE INDEX idx_nodes_folder ON nodes(account_id, folder_id);

  -- Chunks (d1-driver file data)
  CREATE TABLE chunks (node_id INTEGER NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (node_id, seq));

  -- Notes (Notetion)
  CREATE TABLE notes (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, favorite INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, purge_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX idx_notes_account ON notes(account_id, deleted_at, updated_at DESC);
  CREATE INDEX idx_notes_folder ON notes(account_id, folder_id);

  -- Note versions, tags, settings, wiki_links, files (attachments) — from Notetion migrations
  -- (abbreviated; full schema in actual file)
  ```

- [ ] **Step 2: Write `migrations/0002_d1_driver_compat.sql` — Compat views/triggers for d1-driver API**
  - Views: `nodes_compat` (exposes `id`, `path`, `parent_path`, `name`, `is_folder`, `size`, `mime`, `created_at`, `updated_at` without `account_id` for single-user mode)
  - Triggers: auto-create folders table entries when nodes created

- [ ] **Step 3: Write `migrations/0003_notetion_m9.sql` — Remaining Notetion tables**
  - FTS5 virtual table for search
  - Embeddings table
  - Shares, exports, backups, api_keys, oauth tables
  - Sync/credential vault tables (handled by DO migration)

- [ ] **Step 4: Run local migration test**
  - Run: `npm run db:migrate:local`
  - Expected: All tables created in `.wrangler/state`

---

### Task 3: Core Library — Store Layer (D1 Data Access)

**Files:**
- Create: `worker/lib/store.ts` (unified TypeScript port of d1-driver's `store.js` + Notetion patterns)
- Create: `worker/lib/auth.ts` (unified auth: session + basic)
- Create: `worker/lib/util.ts` (ids, timestamps, helpers from Notetion)

**Interfaces:**
- Consumes: Task 2 schema
- Produces: `Store` class with methods for nodes, chunks, folders, notes; `Auth` module

- [ ] **Step 1: Write `worker/lib/util.ts`**
  - `newId(): string` (crypto.randomUUID)
  - `now(): number` (Date.now())
  - `normPath(p: string): string` (from d1-driver)
  - `parentOf(p: string): string | null`
  - `baseName(p: string): string`
  - `joinPath(parent: string, name: string): string`
  - `assertName(name: string): string`
  - `assertChildPath(path: string): string`
  - `guessMime(path: string): string`

- [ ] **Step 2: Write `worker/lib/auth.ts`**
  - `authEnabled(env): boolean` — checks `AUTH_USER` && `AUTH_PASSWORD`
  - `checkBasicAuth(request, env): Promise<boolean>` — timing-safe SHA-256 compare (from d1-driver)
  - `requireAuth(c): Promise<Account>` — session cookie validation (from Notetion)
  - `resolveAccount(db, token): Promise<Account | null>`
  - `createSession(db, accountId, ua): Promise<string>` — returns raw token
  - `hashToken(token): Promise<string>` — SHA-256 hex
  - `deleteSession(db, tokenHash): Promise<void>`

- [ ] **Step 3: Write `worker/lib/store.ts` — Core `Store` class**
  - Constructor: `new Store(db: D1Database, accountId: string)`
  - Folder ops: `listFolders(parentId?)`, `createFolder(path)`, `mkdirp(path)`, `getFolderByPath(path)`, `renameFolder(id, newName)`, `moveFolder(id, newParentId)`, `deleteFolder(id, recursive)`
  - Node ops (files): `getNode(path)`, `listChildren(folderPath)`, `initFile(path, mime, sizeHint)`, `putPiece(nodeId, pieceSeq, bytes)`, `finishFile(nodeId, size)`, `readFile(path)`, `deleteNode(path)`, `moveNode(from, to)`, `copyNode(from, to)`
  - Chunk constants: `CHUNK_SIZE = 512*1024`, `CHUNKS_PER_PIECE = 8`, `PIECE_MAX = 4*1024*1024`, `MAX_FILE_SIZE = 50*1024*1024`
  - Usage stats: `getUsage(): {files, bytes, folders}`
  - All methods use account-scoped queries (WHERE account_id = ?)

- [ ] **Step 4: Write unit tests for store helpers**
  - Run: `npm run test` (tests in `tests/store.test.ts`)
  - Expected: Path normalization, chunk math, auth timing-safe compare pass

---

### Task 4: API Routes — WebDAV (`/dav/*`)

**Files:**
- Create: `worker/routes/dav.ts` (Hono router for WebDAV)
- Modify: `worker/index.ts` to mount `/dav` routes

**Interfaces:**
- Consumes: Task 3 `Store`, `auth.checkBasicAuth`
- Produces: WebDAV RFC 4918 subset endpoints

- [ ] **Step 1: Write `worker/routes/dav.ts`**
  - Middleware: Basic auth check (if `authEnabled(env)`), else allow unauthenticated (public drive)
  - `OPTIONS *` — return DAV headers
  - `PROPFIND` — Depth: 0/1, return RFC 4918 XML with `<D:href>`, `<D:prop><D:resourcetype>`, `<D:getcontentlength>`, `<D:getcontenttype>`, `<D:creationdate>`, `<D:getlastmodified>`, `<D:displayname>`
  - `GET`/`HEAD` — stream file via `store.readFile()` (Range requests: not implemented, return 200 full)
  - `PUT` — chunked upload init + piece + finish (reuse d1-driver logic)
  - `MKCOL` — create folder
  - `DELETE` — delete file/folder (recursive)
  - `MOVE` — `Destination` header, overwrite handling
  - `COPY` — `Destination` header, recursive for folders
  - `LOCK`/`UNLOCK` — stateless stubs (return 200/204)
  - `PROPPATCH` — no-op success
  - Error handling: map `StoreError` to WebDAV status codes

- [ ] **Step 2: Mount in `worker/index.ts`**
  - `app.route("/dav", davRoutes)`

- [ ] **Step 3: Manual WebDAV test with curl**
  - Run: `npm run dev` then `curl -X PROPFIND -H "Depth: 1" http://localhost:5173/dav/`
  - Expected: 207 Multi-Status XML response

---

### Task 5: API Routes — REST (`/api/*`) Unified

**Files:**
- Create: `worker/routes/api.ts` (main API router mounting sub-routers)
- Create: `worker/routes/files.ts` (file CRUD, upload, download — unified)
- Create: `worker/routes/folders.ts` (folder CRUD — unified)
- Create: `worker/routes/notes.ts` (Notetion notes CRUD, versions)
- Create: `worker/routes/search.ts` (FTS5 search)
- Create: `worker/routes/tags.ts`, `settings.ts`, `shares.ts`, `export.ts`, `backups.ts`, `api-keys.ts`, `oauth.ts`, `mcp.ts` (from Notetion, adapted)
- Modify: `worker/index.ts` to mount `/api`

**Interfaces:**
- Consumes: Task 3 `Store`, `auth.requireAuth`
- Produces: JSON API for web UI + WebDAV compatibility

- [ ] **Step 1: Write `worker/routes/files.ts`**
  - `GET /api/files?path=` — list children (folders + files)
  - `GET /api/files/download?path=` — download file
  - `POST /api/files/upload-init` — `{path, size, mime}` → `{id}`
  - `POST /api/files/upload-piece?id=&seq=` — binary body
  - `POST /api/files/upload-finish` — `{id, size}`
  - `POST /api/files/mkdir` — `{path}`
  - `POST /api/files/delete` — `{path}`
  - `POST /api/files/move` — `{from, to}`
  - `POST /api/files/copy` — `{from, to}`
  - `GET /api/files/usage` — storage stats
  - `GET /api/files/dirs` — all folders for move dialog

- [ ] **Step 2: Write `worker/routes/folders.ts`**
  - `GET /api/folders` — tree/list
  - `POST /api/folders` — create
  - `PATCH /api/folders/:id` — rename/move
  - `DELETE /api/folders/:id` — delete (with recursive option)

- [ ] **Step 3: Port Notetion routes (notes, search, tags, settings, etc.)**
  - Adapt to use `account_id` from session
  - Keep optimistic concurrency (`base_version`)
  - FTS5 search via `notes_fts` virtual table

- [ ] **Step 4: Mount all in `worker/routes/api.ts` → `worker/index.ts`**

- [ ] **Step 5: Run typecheck**
  - Run: `npm run typecheck`
  - Expected: No TypeScript errors

---

### Task 6: Frontend — Unified Web UI

**Files:**
- Create: `src/main.tsx` (Preact entry)
- Create: `src/App.tsx` (main layout with sidebar, tabs for Drive/Notes)
- Create: `src/components/DriveView.tsx` (file manager from d1-driver `app.js`)
- Create: `src/components/NotesView.tsx` (Notetion editor: CodeMirror 6, preview, folders)
- Create: `src/components/Shared/*` (common: Toolbar, Dialog, Toast, ContextMenu)
- Create: `src/styles/global.css` (merged dark glassmorphism theme)
- Create: `index.html` (SPA shell)

**Interfaces:**
- Consumes: Task 5 REST API
- Produces: Static assets built to `dist/client`

- [ ] **Step 1: Write `index.html` and `src/main.tsx`**
  - Vite + Preact + Signals setup
  - Mount `App` to `#root`

- [ ] **Step 2: Write `src/App.tsx` — Tabbed layout**
  - Left sidebar: unified folder tree (Drive folders + Notes folders)
  - Top tabs: "Drive" | "Notes" | "Search"
  - Auth state: login form if unauthenticated

- [ ] **Step 3: Port d1-driver `public/app.js` → `DriveView.tsx`**
  - Grid/list view toggle
  - Drag-drop upload (chunked, parallel, progress)
  - Context menu: rename, move, copy, delete, download
  - Preview modal: images, video, audio, text/code
  - Folder tree dialog for move/copy

- [ ] **Step 4: Port Notetion editor → `NotesView.tsx`**
  - CodeMirror 6 with markdown, vim bindings optional
  - Split view: editor | preview (markdown-it + PrismJS + KaTeX + Mermaid)
  - Outline, focus mode, typewriter mode
  - Wiki-links `[[note]]` with autocomplete
  - Tags, favorites, pin, archive
  - Command palette (Cmd+K)

- [ ] **Step 5: Write shared components & styles**
  - Dark glassmorphism CSS variables
  - Responsive: mobile drawer, desktop sidebar

- [ ] **Step 6: Build and preview**
  - Run: `npm run build && npm run preview`
  - Expected: App loads at `http://localhost:4173`, both tabs functional

---

### Task 7: Auth Integration & Session Management

**Files:**
- Create: `worker/routes/auth.ts` (login, logout, me)
- Modify: `worker/lib/auth.ts` (add session cookie helpers)
- Modify: `src/components/LoginForm.tsx`

**Interfaces:**
- Consumes: Task 3 auth utilities
- Produces: Session cookie flow for web UI; Basic auth for WebDAV

- [ ] **Step 1: Write `worker/routes/auth.ts`**
  - `POST /api/auth/login` — username/password → set `HttpOnly; Secure; SameSite=Lax` cookie, return `{account}`
  - `POST /api/auth/logout` — clear cookie
  - `GET /api/auth/me` — return current account from session

- [ ] **Step 2: Implement session middleware in `worker/index.ts`**
  - Parse cookie, attach `account` to context for `/api/*` routes
  - WebDAV routes use Basic auth middleware instead

- [ ] **Step 3: Create login UI in frontend**
  - Form posts to `/api/auth/login`
  - On success, redirect to `/` and fetch `/api/auth/me`

- [ ] **Step 4: Test auth flow**
  - Run: `npm run dev`
  - Expected: Login works, session persists on refresh, logout clears session

---

### Task 8: Migration Scripts & Deployment Config

**Files:**
- Create: `scripts/migrate-from-d1-driver.ts` (for existing d1-drive users)
- Create: `scripts/migrate-from-notetion.ts` (for existing Notetion users)
- Create: `scripts/smoke-test.sh` (integrated test suite)
- Modify: `wrangler.jsonc` (production-ready IDs as placeholders)

**Interfaces:**
- Consumes: All previous tasks
- Produces: Migration tools, deployment checklist

- [ ] **Step 1: Write migration script for d1-driver users**
  - Reads old `nodes`/`chunks` (no account_id)
  - Creates default `account` (admin)
  - Inserts into new `folders` + `nodes` with `account_id`
  - Preserves paths, chunks, metadata

- [ ] **Step 2: Write migration script for Notetion users**
  - Maps old `folders` → new `folders` (add `path`, `is_dav`)
  - Maps old `files` (KV-based) → new `nodes` + `chunks` (fetch from KV, chunk, store in D1)
  - Deletes KV dependency

- [ ] **Step 3: Write integrated smoke test**
  - 35 checks from d1-driver + Notetion API tests
  - CRUD, chunked upload integrity, WebDAV verbs, note CRUD, search, versions

- [ ] **Step 4: Document deployment checklist in README**
  - `wrangler d1 create unified-drive-notes-db` → update `database_id`
  - `wrangler d1 migrations apply unified-drive-notes-db --remote`
  - `wrangler secret put ADMIN_PASSWORD`
  - `wrangler secret put BACKUP_ENCRYPTION_KEY` (optional)
  - `wrangler secret put AUTH_USER` / `AUTH_PASSWORD` (optional, for WebDAV Basic auth)
  - `npm run deploy`

---

### Task 9: Cleanup, Typecheck, Final Verification

**Files:**
- Modify: various (remove dead code, fix types)
- Test: all

**Interfaces:**
- Consumes: Tasks 1-8
- Produces: Clean, deployable codebase

- [ ] **Step 1: Run full typecheck**
  - Run: `npm run typecheck`
  - Expected: Zero errors

- [ ] **Step 2: Run all tests**
  - Run: `npm run test`
  - Expected: All pass

- [ ] **Step 3: Local dev integration test**
  - Run: `npm run dev`
  - Test: WebDAV mount (macOS Finder / rclone), Notetion editor, file upload/download, search

- [ ] **Step 4: Production deploy dry-run**
  - Run: `npm run build && npx wrangler deploy --dry-run`
  - Expected: Build succeeds, Worker bundle size OK

- [ ] **Step 5: Update README.md with integrated docs**
  - Architecture diagram
  - Deploy instructions
  - WebDAV connection guide
  - Notepad usage guide
  - Migration guides

---

## Summary

This plan integrates two Cloudflare-based applications into a single Worker:

| Component | Source | Integration Approach |
|-----------|--------|---------------------|
| File storage (chunked BLOBs) | d1-driver | Unified `nodes` + `chunks` tables, account-scoped |
| WebDAV server | d1-driver | `/dav/*` routes with Basic auth |
| Markdown notepad | Notetion | `/api/notes/*`, CodeMirror 6 editor |
| Folders (unified) | Both | Single `folders` table with `path` + `is_dav` flag |
| Auth | Notetion (sessions) + d1-driver (Basic) | Cookie sessions for UI, Basic for WebDAV |
| Search (FTS5) | Notetion | Preserved on `notes` content |
| Attachments | Notetion (KV) → d1-driver (D1) | Migrated to `nodes`/`chunks` |
| Durable Objects | Notetion | Preserved (`SyncHub`, `CredentialVault`) |
| Deployment | Pages (d1-driver) + Worker (Notetion) | Single Worker with Assets |

Total: 9 tasks, each independently testable. The unified schema (Task 2) is the critical path — all other tasks depend on it.