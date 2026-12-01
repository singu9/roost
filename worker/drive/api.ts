// ─────────────────────────────────────────────────────────────────────────────
// /api/drive/* — JSON API used by the Drive web UI (ported from d1-driver's
// functions/api/[[path]].js). Auth: the normal Roost session cookie.
// Routes:
//   GET    /api/drive/list      ?path=/            → folder listing
//   GET    /api/drive/dirs                         → all folders (for move dialog)
//   GET    /api/drive/usage                        → storage stats
//   GET    /api/drive/download  ?path=             → file bytes
//   GET    /api/drive/file/<path>                  → file bytes at a stable, Markdown-friendly URL
//                                                    (what notes link to; see ./links.ts)
//   POST   /api/drive/mkdir     {path}             → create folder
//   POST   /api/drive/upload-init  {path,size,mime}→ begin chunked upload → {id}
//   POST   /api/drive/upload-piece?id=&seq= (binary body) → store one chunk
//   POST   /api/drive/upload-finish{id,size}       → verify + finalize
//   POST   /api/drive/delete    {path}
//   POST   /api/drive/move      {from,to}
//   POST   /api/drive/copy      {from,to}
// ─────────────────────────────────────────────────────────────────────────────
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../auth";
import { requireAuth } from "../auth";
import * as store from "./store";
import { DRIVE_FILE_PREFIX, decodeDrivePath } from "./links";
import { relinkNotes } from "../attachments";

export const driveRoutes = new Hono<AppEnv>();
driveRoutes.use("*", requireAuth);

type Ctx = Context<AppEnv>;

async function readJson(c: Ctx): Promise<any> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function itemDto(row: any) {
  return {
    name: row.name,
    path: row.path,
    type: row.is_folder ? "folder" : "file",
    size: row.size,
    mime: row.mime,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function fail(c: Ctx, err: unknown) {
  if (err instanceof store.StoreError) return c.json({ error: err.message }, err.status as 400);
  console.error("Drive API error:", err);
  return c.json({ error: (err as Error)?.message || "Internal error" }, 500);
}

// ── Reads ────────────────────────────────────────────────────────────────
driveRoutes.get("/list", async (c) => {
  try {
    const db = c.env.FILES_DB;
    const path = store.normPath(c.req.query("path") || "/");
    const node: any = await store.getNode(db, path);
    if (!node) return c.json({ error: "Folder not found" }, 404);
    if (!node.is_folder) return c.json({ error: "Not a folder" }, 400);
    const children = await store.listChildren(db, path);
    return c.json({ path, items: children.map(itemDto) });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.get("/dirs", async (c) => {
  try {
    return c.json({ folders: await store.listAllFolders(c.env.FILES_DB) });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.get("/usage", async (c) => {
  try {
    return c.json(await store.getUsage(c.env.FILES_DB));
  } catch (err) {
    return fail(c, err);
  }
});

/**
 * Response for a Drive file. SECURITY (from Notetion's attachment handler): never let uploaded
 * HTML/SVG/XML/JS execute in the app origin, which also serves the signed-in notes UI.
 */
export function fileResponse(node: any, bytes: Uint8Array, cacheControl = "private, no-cache"): Response {
  const fname = encodeURIComponent(node.name);
  const mime = String(node.mime || "application/octet-stream");
  const dangerous = /html|svg|xml|javascript/i.test(mime) || /\.(html?|svg|xml|js|mjs)$/i.test(node.name);
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": dangerous ? "application/octet-stream" : mime,
      "content-length": String(bytes.byteLength),
      "content-disposition": `${dangerous ? "attachment" : "inline"}; filename*=UTF-8''${fname}`,
      "cache-control": cacheControl,
      etag: `"${node.size}-${node.updated_at}"`,
      "x-content-type-options": "nosniff",
    },
  });
}

// GET also answers HEAD in Hono.
driveRoutes.get("/download", async (c) => {
  try {
    const path = store.assertChildPath(c.req.query("path") || "");
    const { node, bytes } = await store.readFile(c.env.FILES_DB, path);
    return fileResponse(node, bytes);
  } catch (err) {
    return fail(c, err);
  }
});

// GET /api/drive/file/<encoded path> — the stable URL notes use for attachments and inserted Drive files.
driveRoutes.get("/file/*", async (c) => {
  try {
    const tail = new URL(c.req.url).pathname.slice(DRIVE_FILE_PREFIX.length);
    const path = decodeDrivePath(tail);
    if (!path) return c.json({ error: "Bad path" }, 400);
    const { node, bytes } = await store.readFile(c.env.FILES_DB, store.assertChildPath(path));
    return fileResponse(node, bytes);
  } catch (err) {
    return fail(c, err);
  }
});

// ── Writes ───────────────────────────────────────────────────────────────
driveRoutes.post("/mkdir", async (c) => {
  try {
    const body = await readJson(c);
    const path = store.assertChildPath(body.path);
    await store.createFolder(c.env.FILES_DB, path);
    return c.json({ ok: true, path });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/upload-init", async (c) => {
  try {
    const body = await readJson(c);
    const path = store.assertChildPath(body.path);
    const size = Number(body.size) || 0;
    if (size > store.MAX_FILE_SIZE) return c.json({ error: "Max file size is 50 MB" }, 413);
    const id = await store.initFile(c.env.FILES_DB, path, body.mime, size);
    return c.json({ ok: true, id });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/upload-piece", async (c) => {
  try {
    const id = Number(c.req.query("id"));
    const seq = Number(c.req.query("seq"));
    if (!Number.isInteger(id) || !Number.isInteger(seq)) {
      return c.json({ error: "Bad id/seq" }, 400);
    }
    const buf = new Uint8Array(await c.req.arrayBuffer());
    if (!buf.byteLength) return c.json({ error: "Empty chunk" }, 400);
    await store.putPiece(c.env.FILES_DB, id, seq, buf);
    return c.json({ ok: true, received: buf.byteLength });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/upload-finish", async (c) => {
  try {
    const body = await readJson(c);
    const id = Number(body.id);
    const size = Number(body.size) || 0;
    if (!Number.isInteger(id)) return c.json({ error: "Bad id" }, 400);
    if (size > store.MAX_FILE_SIZE) return c.json({ error: "Max file size is 50 MB" }, 413);
    const bytes = await store.finishFile(c.env.FILES_DB, id, size);
    return c.json({ ok: true, size: bytes });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/delete", async (c) => {
  try {
    const body = await readJson(c);
    const path = store.assertChildPath(body.path);
    await store.deleteNode(c.env.FILES_DB, path);
    return c.json({ ok: true });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/move", async (c) => {
  try {
    const body = await readJson(c);
    const from = store.assertChildPath(body.from);
    const to = store.assertChildPath(body.to);
    await store.moveNode(c.env.FILES_DB, from, to);
    // Notes that link the moved file (or files inside a moved folder) follow it.
    const relinked = await relinkNotes(c.env, from, to).catch((err) => {
      console.error("relink failed", err);
      return 0;
    });
    return c.json({ ok: true, relinked });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.post("/copy", async (c) => {
  try {
    const body = await readJson(c);
    await store.copyNode(c.env.FILES_DB, body.from, body.to);
    return c.json({ ok: true });
  } catch (err) {
    return fail(c, err);
  }
});

driveRoutes.all("*", (c) => c.json({ error: "Unknown API route" }, 404));
