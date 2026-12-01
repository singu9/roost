# Roost

**Roost: Cloudflare D1 WebDAV Drive + Markdown Notepad** — runs entirely on Cloudflare Workers Free plan.

A single Worker that combines:
- 📁 **WebDAV Drive** — mount from macOS Finder, Windows Explorer, rclone, Cyberduck
- 📝 **Markdown Notepad** — CodeMirror 6 editor, live preview, wiki-links, tags, search
- ☁️ **Cloudflare Native** — D1 for all storage (no KV), Workers for compute, Durable Objects for sync

*Your files and notes, settled on the edge.*

## Features

### Drive (WebDAV + Web UI)
- Chunked uploads (4 MB pieces → 512 KiB D1 rows) with progress bars
- Drag & drop, multi-select, move/copy/rename/delete
- Grid & list views, folder tree navigation
- Preview images, video, audio, text/code inline
- WebDAV at `/dav/` — mount anywhere

### Notepad
- CodeMirror 6 with Markdown, syntax highlighting, vim bindings
- Split editor/preview with sync scroll
- KaTeX math, Mermaid diagrams, PrismJS code highlighting
- Wiki-links `[[note]]` with autocomplete
- Tags, favorites, pin, archive, trash/restore
- Full-text search (FTS5), version history
- Command palette (Cmd+K)

### Unified
- Single Cloudflare Worker deployment
- Session auth (web) + HTTP Basic auth (WebDAV)
- Shared folder tree (Drive folders + Notes folders)
- D1 only — no KV dependency
- Durable Objects for realtime sync

## Quick Deploy (5 minutes)

```bash
# 1. Clone & install
git clone https://github.com/singu9/roost.git
cd roost
npm install

# 2. Create the two D1 databases
npx wrangler d1 create roost-notes   # notes, login, settings
npx wrangler d1 create roost-files   # file drive
# Copy each printed database_id into wrangler.jsonc

# 3. Run migrations locally
cp .dev.vars.example .dev.vars
# Edit .dev.vars with a strong ADMIN_PASSWORD
npm run db:migrate:local

# 4. Start dev server
npm run dev
# Open http://localhost:5173

# 5. Deploy to Cloudflare
npx wrangler d1 migrations apply roost-notes --remote
npx wrangler d1 migrations apply roost-files --remote
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put BACKUP_ENCRYPTION_KEY  # optional
npm run deploy
```

## Databases

Roost uses two D1 databases, each with one SQL file:

| Database | Binding | SQL file | Contents |
|---|---|---|---|
| `roost-notes` | `DB` | `migrations/notes/0001_init.sql` | Login, sessions, settings, note folders, notes, versions, tags, full-text search, shares, OAuth, backups |
| `roost-files` | `FILES_DB` | `migrations/files/0001_init.sql` | Drive: `nodes` (every file and folder, keyed by path; `/` is implicit) and `chunks` (file bytes, 512 KiB per row) |

```bash
# Create (once), then paste each database_id into wrangler.jsonc
npx wrangler d1 create roost-notes
npx wrangler d1 create roost-files

# Apply the schema locally
npx wrangler d1 migrations apply roost-notes --local
npx wrangler d1 migrations apply roost-files --local

# Apply the schema to Cloudflare
npx wrangler d1 migrations apply roost-notes --remote
npx wrangler d1 migrations apply roost-files --remote
```

The two databases are independent: there are no foreign keys between them. A database created from older Roost migrations (the single `roost-db`) must be recreated, since D1 tracks migrations by file name.

## Deploy from the Dashboard (no CLI)

1. **Create the databases.** Go to Storage & Databases → D1 → Create, and make `roost-notes` and `roost-files`.
2. **Load the schemas.** Open each database's **Console** tab and run its SQL file:
   - `roost-notes` ← `migrations/notes/0001_init.sql`
   - `roost-files` ← `migrations/files/0001_init.sql`
3. **Add the IDs.** Copy each database ID into `wrangler.jsonc` (`REPLACE_WITH_NOTES_DATABASE_ID`, `REPLACE_WITH_FILES_DATABASE_ID`) and commit.
4. **Create the Worker.** Go to Workers & Pages → Create → Import a repository, pick this repo, and set:
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
5. **Set the login.** In the Worker's Settings → Variables and Secrets, add `ADMIN_USERNAME` and `ADMIN_PASSWORD` as **Secrets** (and `BACKUP_ENCRYPTION_KEY` if you use backups). There is no default username. Secrets survive deploys; changing `ADMIN_USERNAME` later renames the same account, so your notes stay.

> **Note:** The Console does not record migrations. Once you set a database up this way, don't run `wrangler d1 migrations apply` on it: it would try to create the tables again and fail. If the notes schema's full-text search triggers won't run in the Console, apply that file with wrangler instead (see Databases).

## WebDAV Connection

**Mount URL:** `https://<your-worker>.workers.dev/dav/`

| Client | Instructions |
|--------|--------------|
| **macOS Finder** | ⌘K → paste URL → enter credentials |
| **Windows Explorer** | `net use W: https://.../dav/ /user:admin yourpassword` |
| **rclone** | `rclone config` → type `webdav`, vendor `other` |
| **Cyberduck** | New Connection → WebDAV (HTTPS) |

WebDAV always requires a login: use the same `ADMIN_USERNAME` / `ADMIN_PASSWORD` as the web UI.

## Project Structure

```
roost/
├── worker/                    # Cloudflare Worker (Hono)
│   ├── index.ts              # Entry point
│   ├── lib/
│   │   ├── auth.ts           # Session + Basic auth
│   │   ├── store.ts          # Notes data layer (roost-notes)
│   │   ├── drive.ts          # Drive data layer (roost-files)
│   │   ├── util.ts           # Helpers
│   │   └── cron.ts           # Scheduled cleanup
│   ├── routes/
│   │   ├── auth.ts           # /api/auth/*
│   │   ├── dav.ts            # /dav/* (WebDAV)
│   │   ├── files.ts          # /api/files/* (Drive REST)
│   │   ├── folders.ts        # /api/folders/*
│   │   ├── notes.ts          # /api/notes/* (Notepad)
│   │   ├── search.ts         # /api/search/*
│   │   ├── tags.ts           # /api/tags/*
│   │   └── settings.ts       # /api/settings/*
│   └── do/
│       ├── sync-hub.ts       # Durable Object: realtime sync
│       └── credential-vault.ts
├── src/                       # Frontend (Preact + Vite)
│   ├── main.tsx              # Entry
│   ├── App.tsx               # Main layout (tabs: Drive/Notes/Search)
│   ├── components/
│   │   ├── Shared.tsx        # Toast, Modal, ContextMenu, etc.
│   │   ├── DriveView.tsx     # File manager
│   │   └── NotesView.tsx     # Markdown editor
│   └── styles/
│       └── global.css        # Dark glassmorphism theme
├── migrations/
│   ├── notes/0001_init.sql   # roost-notes schema
│   └── files/0001_init.sql   # roost-files schema (d1-driver)
├── wrangler.jsonc            # Worker config
├── package.json
├── tsconfig.json
├── vite.config.ts
└── .dev.vars.example
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Cloudflare Worker                        │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │  /dav/*     │  │ /api/*      │  │  Static Assets      │  │
│  │  WebDAV     │  │  REST API   │  │  (Preact + Vite)    │  │
│  │  (Basic)    │  │  (Session)  │  │  Drive + Notes UI   │  │
│  └──────┬──────┘  └──────┬──────┘  └──────────┬──────────┘  │
│         │                │                     │             │
│         │                ├─────────────────────┘             │
│         ▼                ▼                                   │
│  ┌──────────────┐  ┌──────────────┐                          │
│  │ roost-files  │  │ roost-notes  │                          │
│  │ (FILES_DB)   │  │ (DB)         │                          │
│  │ - nodes      │  │ - accounts   │                          │
│  │ - chunks     │  │ - sessions   │                          │
│  │              │  │ - settings   │                          │
│  │              │  │ - folders    │                          │
│  │              │  │ - notes, FTS │                          │
│  │              │  │ - tags       │                          │
│  └──────────────┘  └──────────────┘                          │
└─────────────────────────────────────────────────────────────┘
```

## Development

```bash
npm run dev          # Vite + local workerd (D1/KV/DO simulated)
npm run build        # Production build
npm run preview      # Test built app locally
npm run typecheck    # TypeScript check (src + worker)
npm run test         # Run tests
npm run db:migrate:local   # Apply migrations to local D1
npm run db:reset:local     # Wipe local D1 and re-migrate
```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `ADMIN_USERNAME` | Yes | Username for the web UI and WebDAV. Secret; no default |
| `ADMIN_PASSWORD` | Yes | Password for the web UI and WebDAV. Set via `wrangler secret put` |
| `DAV_CORS_ORIGINS` | No | CORS for browser WebDAV (default: `*`) |
| `MAX_FILE_SIZE` | No | Upload limit in bytes (default: 50MB) |
| `BACKUP_ENCRYPTION_KEY` | No | For off-site backups (Notetion feature) |
| `ENABLE_MCP_OAUTH` | No | Enable MCP/OAuth endpoints (default: false) |

## Migration from d1-driver / Notetion

Run the migration scripts in `scripts/` (to be added) to import existing data.

## License

MIT — see [LICENSE](LICENSE) for details.

---

**Roost** — Your files and notes, settled on the edge.