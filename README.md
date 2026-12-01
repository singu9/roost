# Roost

Private **Markdown notepad + WebDAV file drive** running entirely on the **Cloudflare Workers Free plan**.

Roost is one Worker with two sections, switched from the sidebar (or the bottom tab bar on phones):

- **Notes** — the full Notetion notepad: CodeMirror 6 Markdown editor, live preview, wiki-links, backlinks,
  graph, outline, command palette, version history, full-text search, tags, sharing, MCP, AI search,
  backups, API keys, offline editing, PWA and English / 正體中文 UI.
- **Drive** — the d1-driver file manager: files stored in D1 in 512 KiB chunks, chunked parallel uploads,
  drag & drop, grid/list views, move / copy / rename / delete, previews, and a WebDAV server at `/dav/`.

Everything lives in your own Cloudflare account: two D1 databases, two Durable Objects, two cron triggers. No KV, no R2.

## Features

### Notes (from Notetion)
| Feature | Details |
| --- | --- |
| Markdown editor | CodeMirror 6 with Markdown syntax highlighting (headings, emphasis, lists, code, links), line numbers, folding, search |
| Live preview | Per pane: edit / split / preview, sync scroll; markdown-it + PrismJS code highlighting + KaTeX math + Mermaid diagrams, callouts (`> [!tip]`), task lists, `%%comments%%` |
| Writing modes | Independent title field, desktop dual panes, outline panel, focus mode, typewriter mode |
| Wiki | `[[Note title]]` links, `![[embeds]]`, block refs `[[title#^id]]`, backlinks panel, knowledge graph (d3-style force view) |
| Organise | Folders (drag notes onto folders), inline `#tags`, favorite / pin / archive, trash with 30-day purge |
| Search | Command palette (Ctrl/Cmd+K), D1 FTS5 + CJK substring fallback, recents; optional semantic / hybrid search via Workers AI |
| History | Version snapshot on every content change, restore from Version history; retention cron (50 per note) |
| Attachments | Paperclip button, paste or drag & drop into the editor uploads a file (≤ 5 MB) and inserts a Markdown image / link at the cursor. Attachments are **real Drive files** in one `/Attachments` folder (see [Attachments are Drive files](#attachments-are-drive-files)) |
| Insert from Drive | Drive button in the editor toolbar opens a small folder browser; picking a file inserts a link to it (image syntax for images). In the Drive, a file's right-click menu has **Insert into current note** |
| Sharing & export | Public share links `/s/:slug` with optional passphrase and expiry; JSON / Markdown export |
| Backups | Manual and scheduled (cron) backups to your own WebDAV or S3, credentials encrypted with `BACKUP_ENCRYPTION_KEY` |
| MCP / API | API keys (`ink_…`), MCP server at `/mcp`, OAuth 2.1 + PKCE (off unless `ENABLE_MCP_OAUTH=true`) |
| Offline & sync | Installable PWA, IndexedDB cache and offline write queue, optimistic concurrency, `SyncHub` Durable Object for live updates across devices |
| UI | Light / dark / system theme, 6 accent colours, English and 正體中文, mobile layout with bottom tab bar |

### Drive (from d1-driver)
| Feature | Details |
| --- | --- |
| Upload | Button or drag & drop anywhere; 4 MB pieces × 3 in parallel, progress tray, automatic retry, 50 MB per file |
| Folders | New folder; WebDAV `MKCOL` |
| Browse | Breadcrumbs, grid / list view, filter current folder, sort by name / size / date, storage ring (D1 500 MB free-plan limit) |
| Actions | Right-click menu: open, download, copy direct link, rename, move to…, copy to…, delete; multi-select (checkbox / Ctrl-click / Ctrl+A) with bulk move and delete; Backspace = up, Delete = delete |
| Thumbnails | Grid tiles show real thumbnails for images (png, jpg, gif, webp, avif, bmp, ico; SVG only through `<img>`) and a first-frame thumbnail with a play badge for video (mp4, webm, mov, m4v, ogv); audio gets its own icon; list view shows small thumbnails. Made in the browser (no server-side resizing), only for tiles on screen, kept in memory so folders don't re-download them; images over 15 MB keep their icon. The editor's **Insert from Drive** picker shows them too |
| Preview | Images full-size with zoom-to-fit (click to zoom), ← / → and arrow buttons to page through the folder's images, videos and audio; video and audio with native controls; PDFs in an embedded viewer; text / Markdown / code as text |
| WebDAV | `/dav/`: `OPTIONS PROPFIND PROPPATCH GET HEAD PUT MKCOL DELETE MOVE COPY LOCK UNLOCK` (locks are stateless stubs so Finder / iOS / Office treat the share as writable) |

## Login

There is exactly **one** account. Its username and password come from two Worker **secrets**:
`ADMIN_USERNAME` and `ADMIN_PASSWORD`. Neither has a default. If either is missing, sign-in (and WebDAV) answers
HTTP 500 with a message naming the missing secret.

- The first successful sign-in creates the account and seeds two starter notes.
- Changing `ADMIN_USERNAME` later **renames** that same account; all notes and files stay.
- The web UI and WebDAV use the same username and password. WebDAV always requires it (HTTP Basic auth).
- Failed sign-ins are rate-limited per IP (8 failures / 15 minutes), for the web login and WebDAV alike.

## Configuration

| Name | Type | Required | Purpose |
| --- | --- | --- | --- |
| `ADMIN_USERNAME` | Secret | **Yes** | Username of the single account (web + WebDAV) |
| `ADMIN_PASSWORD` | Secret | **Yes** | Password of the single account (web + WebDAV) |
| `BACKUP_ENCRYPTION_KEY` | Secret | No | Encrypts off-site backup credentials. Only needed to create backup configs. Generate with `openssl rand -base64 48`; keep a copy (losing or changing it makes saved backup configs unreadable) |
| `APP_VERSION` | Variable (`wrangler.jsonc`) | No | Shown by `/api/health` |
| `ENABLE_MCP_OAUTH` | Variable (`wrangler.jsonc`) | No | `"true"` enables `/mcp`, `/oauth`, `/api/oauth`, `/api/api-keys`; otherwise they return 404 |
| `DAV_CORS_ORIGINS` | Variable | No | `*` or a comma-separated list of origins allowed to call `/dav/` from a browser app. Unset = no CORS |
| `DAV_DEBUG` | Variable | No | `1` puts the real error text into WebDAV 500 responses |

Never put `ADMIN_USERNAME` / `ADMIN_PASSWORD` in `wrangler.jsonc`: a deploy re-applies `vars` and would overwrite them.
Secrets set in the dashboard survive deploys.

| Binding | Resource | Contents |
| --- | --- | --- |
| `DB` | D1 `roost-notes` | Accounts, sessions, notes, folders, tags, settings, versions, FTS, wiki links, MCP / OAuth / API keys, AI vectors, shares, backups, login attempts |
| `FILES_DB` | D1 `roost-files` | Drive `nodes` + `chunks` (note attachments are ordinary Drive files here) |
| `SYNC_HUB` | Durable Object (SQLite) | Live sync WebSocket hub |
| `CREDENTIAL_VAULT` | Durable Object (SQLite) | Kept for the existing DO migration (backup credentials now live encrypted in D1) |
| `AI` | Workers AI | Optional semantic search embeddings |
| Crons | `17 3 * * *`, `0 */6 * * *` | Cleanup (sessions, trash purge, version retention) and scheduled backups |

Each database has exactly one schema file: `migrations/notes/0001_init.sql` and `migrations/files/0001_init.sql`.

## Deploy from the Cloudflare dashboard

Roost is a **Worker with static assets** (not a Pages project), deployed with Workers Builds.

**1. Create the two databases** — Storage & databases → D1 → *Create*: `roost-notes` and `roost-files`.
If you create new ones, copy each *Database ID* into `wrangler.jsonc` (`d1_databases[].database_id`) and push.
The IDs already in this repo are the existing `roost-notes` / `roost-files` databases.

**2. Load the schemas** — open each database → *Console*, paste the whole file and run it:
- `roost-notes` ← `migrations/notes/0001_init.sql`
- `roost-files` ← `migrations/files/0001_init.sql`

Run each file once, on an empty database. The Console does not record migrations, so afterwards do not also run
`wrangler d1 migrations apply` against that database (it would try to create the tables again). If the Console rejects
the full-text-search triggers in the notes file (`CREATE TRIGGER … BEGIN … END;`), run that file with wrangler instead:
`npx wrangler d1 execute roost-notes --remote --file=migrations/notes/0001_init.sql`.

> Upgrading from an earlier Roost build? Its tables differ. Start from empty databases (create new ones, or drop the
> old tables in the Console), then load the two files above.
>
> Coming from the build that kept note attachments in separate `files` / `file_chunks` tables? Those tables are no
> longer used and old `/api/files/<id>` links no longer resolve. Re-attach those files (they then land in
> `/Attachments/…`), and drop the old tables in the `roost-files` Console: `DROP TABLE file_chunks; DROP TABLE files;`

**3. Import the repository** — Workers & Pages → *Create* → *Import a repository* → pick this repo, branch `main`.
- Worker name: `roost` (must equal `"name"` in `wrangler.jsonc`)
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- If the build says `vite: not found`, add the build variable `NODE_ENV=development` (or use `npm install --include=dev && npm run build`).

**4. Set the secrets** — Worker → Settings → *Variables and Secrets* → *Add* → type **Secret**:
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, and optionally `BACKUP_ENCRYPTION_KEY`.

**5. Deploy and check** — push a commit or *Retry deployment*. Open `https://roost.<your-subdomain>.workers.dev`,
check `/api/health`, sign in. Cron triggers are registered by the deploy.

Optional: to compute AI embeddings in the background instead of during the save request, create a Queue and add a
producer binding named `EMBEDDING_QUEUE` plus a consumer for the same queue; the Worker uses it automatically when present.

## WebDAV

Mount URL: `https://<your-worker>/dav/` — sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

| Client | How |
| --- | --- |
| macOS Finder | Go → Connect to Server (⌘K) → `https://<your-worker>/dav/` |
| Windows Explorer | Map network drive → `https://<your-worker>/dav/` |
| rclone | `rclone config` → type `webdav`, vendor `other`, URL `https://<your-worker>/dav/` |
| Cyberduck | Open Connection → WebDAV (HTTPS) |

The Drive tab and WebDAV show the same files. Files over 50 MB are refused.

## Attachments are Drive files

There is one file store. A file attached to a note (paperclip, paste, drag & drop, or `POST /api/files`) is saved
through the Drive store as a normal Drive file:

```
/Attachments/<file name>        e.g. /Attachments/photo.png
```

- All note attachments go into the one `/Attachments` folder (no per-note subfolders). The file name is made safe
  (`/ \ : * ? " < > |` and control characters removed). A name that already exists gets a file-manager suffix:
  `photo.png`, `photo (2).png`, `photo (3).png` …
- The file shows in the Drive tab and over WebDAV, and can be previewed, renamed, moved, copied and deleted there like
  any other file.
- The note gets a Markdown image (`![photo.png](…)`) or link (`[report.pdf](…)`) to the stable URL
  `/api/drive/file/<path>`, each path segment percent-encoded, e.g.
  `/api/drive/file/Attachments/photo.png`. It needs the normal session cookie, so it works in the editor
  preview and anywhere you are signed in.
- **Insert from Drive** (Drive button in the editor toolbar) links any existing Drive file the same way, including
  big files uploaded with the Drive's chunked uploader (up to 50 MB). In the Drive, right-click a file →
  **Insert into current note** appends the link to the note open in the active editor pane.
- **Shared notes**: on a public share page `/s/<slug>`, links to `/api/drive/file/…` are rewritten to
  `/s/<slug>/file/…`. That route serves only Drive files the shared note links to (anything else is 404), follows the
  share's expiry and trash state, and for passphrase-protected shares requires the unlock cookie set when the
  passphrase was entered. The rest of the Drive stays private.
- **Deleting a note does not delete its Drive files.** You manage them in the Drive's `/Attachments`
  folder.
- **Renaming or moving a file or folder** in the Drive tab or over WebDAV (`MOVE`) rewrites the links in every note
  that pointed at the old path; each rewritten note gets a version snapshot and a normal version bump, so an editor
  open on that note elsewhere reports a conflict and reloads. The link text (`![old name.png]`) is left as it was.
  `COPY` does not change notes. A link to a file that was **deleted** stays in the note and shows as a broken
  image / link. Files changed outside Roost's Worker (for example by editing the D1 tables directly) are not tracked.
- JSON export lists, per note, the Drive paths it links to (`drive_files`). File bytes are not inside the export or
  the off-site note backups; back them up through WebDAV (for example with `rclone sync`).

## How storage works

D1 is SQLite, so file bytes are stored as BLOB rows of 512 KiB in `chunks` (one storage for Drive files and note
attachments), far below D1's per-value limit. Drive uploads arrive as 4 MB pieces (8 chunks each) so no request
exceeds Cloudflare's limits; downloads stream the chunks in order. Every route that serves file bytes
(`/api/drive/file/…`, `/api/drive/download`, WebDAV `GET`, `/s/<slug>/file/…`) answers HTTP **Range** requests
(`206 Partial Content`, `Accept-Ranges: bytes`, `416` for unsatisfiable ranges) by reading only the chunk rows
the range covers, so video and audio seek and play in Safari. HTML / SVG / XML / JS are always sent as an
`application/octet-stream` attachment. Folders are explicit rows, so empty folders
survive sync clients. Writes through WebDAV are staged and swapped in atomically.

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars        # local test credentials only
npm run db:migrate:local              # applies both schemas to the local D1s (.wrangler/state)
npm run dev                           # http://localhost:5173
```

| Script | Purpose |
| --- | --- |
| `dev` | Vite dev server + local `workerd` (D1 / DO simulated; Workers AI is remote and optional) |
| `build` | Production build (client → `dist/client`, worker → `dist/worker` + generated `wrangler.json`) |
| `preview` | Run the built app in local `workerd` |
| `typecheck` | Generate binding types and run `tsc` for `src/` and `worker/` |
| `test` | Unit tests (FTS, rate limiting, shares, MCP, autosave, service worker, …) |
| `db:migrate:local` / `db:reset:local` | Apply / wipe and re-apply the local schemas |

End-to-end checks against a running build (`npm run build && npx vite preview --port 4173`):

```sh
ROOST_URL=http://localhost:4173 ROOST_USER=localdev ROOST_PASSWORD=local-dev-password bash tests/api_smoke.sh
ROOST_URL=http://localhost:4173 ROOST_USER=localdev ROOST_PASSWORD=local-dev-password python tests/ui_test.py
```

## Project layout

```
worker/            Hono Worker (from Notetion) + drive/ (from d1-driver)
  index.ts         routes: /api/*, /dav/*, /s/*, /mcp, /oauth, /sync, cron, queue consumer
  auth.ts          single-admin login from ADMIN_USERNAME / ADMIN_PASSWORD secrets
  attachments.ts   POST /api/files (note attachments saved as Drive files) + relinking notes after Drive moves
  drive/store.ts   d1-driver data layer (nodes + chunks)
  drive/links.ts   pure helpers: /api/drive/file URLs, collision names, link rewriting (unit-tested)
  drive/api.ts     /api/drive/* JSON API for the Drive UI, incl. /api/drive/file/<path>
  drive/dav.ts     /dav/* WebDAV server
  do/              SyncHub, CredentialVault Durable Objects
src/               Preact app (from Notetion)
  drive/           Drive section: d1-driver's UI (DriveView.tsx markup, drive.ts controller, drive.css)
  components/DriveFilePicker.tsx   "Insert from Drive" folder browser in the editor
migrations/notes/0001_init.sql   roost-notes schema
migrations/files/0001_init.sql   roost-files schema
```

## Credits & license

MIT — see [LICENSE](LICENSE). Roost is built from the original code of
[Notetion](https://github.com/transfermer/Notetion) (notepad, MIT) and [d1-driver](https://github.com/sngpro/d1-driver) (drive + WebDAV).
