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
git clone https://github.com/siung9/roost.git
cd roost
npm install

# 2. Create D1 database
npx wrangler d1 create roost-db
# Copy the printed database_id to wrangler.jsonc

# 3. Run migrations locally
cp .dev.vars.example .dev.vars
# Edit .dev.vars with a strong ADMIN_PASSWORD
npm run db:migrate:local

# 4. Start dev server
npm run dev
# Open http://localhost:5173

# 5. Deploy to Cloudflare
npx wrangler d1 migrations apply roost-db --remote
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put BACKUP_ENCRYPTION_KEY  # optional
npm run deploy
```

## WebDAV Connection

**Mount URL:** `https://<your-worker>.workers.dev/dav/`

| Client | Instructions |
|--------|--------------|
| **macOS Finder** | ⌘K → paste URL → enter credentials |
| **Windows Explorer** | `net use W: https://.../dav/ /user:admin yourpassword` |
| **rclone** | `rclone config` → type `webdav`, vendor `other` |
| **Cyberduck** | New Connection → WebDAV (HTTPS) |

Set `AUTH_USER` and `AUTH_PASSWORD` secrets for Basic auth, or leave unset for public drive.

## Project Structure

```
roost/
├── worker/                    # Cloudflare Worker (Hono)
│   ├── index.ts              # Entry point
│   ├── lib/
│   │   ├── auth.ts           # Session + Basic auth
│   │   ├── store.ts          # D1 data layer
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
├── migrations/               # D1 schema
│   ├── 0001_init.sql         # Core tables
│   ├── 0002_d1_driver_compat.sql
│   └── 0003_notetion_m9.sql  # Notetion M1-M9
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
│         └────────────────┼─────────────────────┘             │
│                          ▼                                   │
│                   ┌─────────────┐                            │
│                   │  D1 Database│                            │
│                   │  - accounts │                            │
│                   │  - folders  │                            │
│                   │  - nodes    │                            │
│                   │  - chunks   │                            │
│                   │  - notes    │                            │
│                   │  - tags     │                            │
│                   │  - FTS5     │                            │
│                   └─────────────┘                            │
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
| `ADMIN_USERNAME` | No | Default: `admin` |
| `ADMIN_PASSWORD` | Yes | Set via `wrangler secret put` |
| `AUTH_USER` | No | WebDAV Basic auth username |
| `AUTH_PASSWORD` | No | WebDAV Basic auth password |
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