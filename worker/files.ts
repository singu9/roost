import { Hono } from "hono";
import type { AppEnv } from "./auth";
import { requireAuth } from "./auth";
import { newId, now } from "./util";

export const filesRoutes = new Hono<AppEnv>();
filesRoutes.use("*", requireAuth);

/**
 * 5 MB cap: the Free plan gives only 10 ms of CPU per invocation, so keep
 * single-request buffering small. Larger files belong in the Drive.
 *
 * Attachment bytes live in the roost-files D1 database (binding FILES_DB), split into
 * 512 KiB BLOB rows in `file_chunks` the same way the Drive stores files in `chunks`;
 * metadata lives in `files` in the same database.
 */
const MAX_SIZE = 5 * 1024 * 1024;
const CHUNK_SIZE = 512 * 1024;
const INSERT_BATCH = 8;

async function writeChunks(db: D1Database, fileId: string, bytes: Uint8Array): Promise<void> {
  const total = Math.ceil(bytes.byteLength / CHUNK_SIZE) || 0;
  let batch: D1PreparedStatement[] = [];
  for (let seq = 0; seq < total; seq++) {
    batch.push(
      db.prepare(`INSERT INTO file_chunks (file_id, seq, data) VALUES (?1, ?2, ?3)`)
        .bind(fileId, seq, bytes.slice(seq * CHUNK_SIZE, (seq + 1) * CHUNK_SIZE)),
    );
    if (batch.length >= INSERT_BATCH) {
      await db.batch(batch);
      batch = [];
    }
  }
  if (batch.length) await db.batch(batch);
}

async function readChunks(db: D1Database, fileId: string, size: number): Promise<Uint8Array | null> {
  const out = new Uint8Array(size);
  let o = 0;
  let offset = 0;
  const PAGE = 4;
  for (;;) {
    const page = await db
      .prepare(`SELECT data FROM file_chunks WHERE file_id = ?1 ORDER BY seq LIMIT ?2 OFFSET ?3`)
      .bind(fileId, PAGE, offset)
      .all<{ data: ArrayBuffer | number[] }>();
    const rows = page.results ?? [];
    for (const row of rows) {
      const part = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data as number[]);
      if (o + part.length > out.length) return null; // size metadata disagrees with stored bytes
      out.set(part, o);
      o += part.length;
    }
    if (rows.length < PAGE) break;
    offset += PAGE;
  }
  return o === out.length ? out : null;
}
const NAME_MAX = 180;

function sanitizeName(name: string): string {
  const base = name.replace(/[\r\n"\\/]+/g, "_").trim().slice(0, NAME_MAX);
  return base || "file";
}

// GET /api/files?note_id= — attachment metadata list
filesRoutes.get("/", async (c) => {
  const accountId = c.get("account").id;
  const noteId = c.req.query("note_id");
  const { results } = noteId
    ? await c.env.FILES_DB.prepare(
        `SELECT id, note_id, name, mime_type, size, kind, created_at FROM files
          WHERE account_id = ?1 AND note_id = ?2 ORDER BY created_at DESC LIMIT 200`,
      )
        .bind(accountId, noteId)
        .all()
    : await c.env.FILES_DB.prepare(
        `SELECT id, note_id, name, mime_type, size, kind, created_at FROM files
          WHERE account_id = ?1 ORDER BY created_at DESC LIMIT 200`,
      )
        .bind(accountId)
        .all();
  return c.json({ files: results ?? [] });
});

// POST /api/files — multipart/form-data with a "file" field (+ optional "note_id")
filesRoutes.post("/", async (c) => {
  const accountId = c.get("account").id;
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "file_required" }, 400);
  if (file.size === 0) return c.json({ error: "empty_file" }, 400);
  if (file.size > MAX_SIZE) return c.json({ error: "file_too_large", max_bytes: MAX_SIZE }, 413);

  const noteIdRaw = form?.get("note_id");
  const noteId = typeof noteIdRaw === "string" && noteIdRaw ? noteIdRaw : null;
  if (noteId) {
    const note = await c.env.DB.prepare(`SELECT id FROM notes WHERE id = ?1 AND account_id = ?2`)
      .bind(noteId, accountId)
      .first();
    if (!note) return c.json({ error: "note_not_found" }, 400);
  }

  const id = newId();
  const name = sanitizeName(file.name || "file");
  const mime = file.type || "application/octet-stream";
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    await writeChunks(c.env.FILES_DB, id, bytes);
  } catch (err) {
    await c.env.FILES_DB.prepare(`DELETE FROM file_chunks WHERE file_id = ?1`).bind(id).run().catch(() => {});
    throw err;
  }
  await c.env.FILES_DB.prepare(
    `INSERT INTO files (id, account_id, note_id, name, mime_type, size, kind, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'attachment', ?7)`,
  )
    .bind(id, accountId, noteId, name, mime, bytes.byteLength, now())
    .run();

  return c.json({ file: { id, url: `/api/files/${id}`, name, mime_type: mime, size: file.size } }, 201);
});

// GET /api/files/:id — serve the blob (immutable: ids are never reused)
filesRoutes.get("/:id", async (c) => {
  const accountId = c.get("account").id;
  const row = await c.env.FILES_DB.prepare(`SELECT id, name, mime_type, size FROM files WHERE id = ?1 AND account_id = ?2`)
    .bind(c.req.param("id"), accountId)
    .first<{ id: string; name: string; mime_type: string; size: number }>();
  if (!row) return c.json({ error: "not_found" }, 404);

  const blob = await readChunks(c.env.FILES_DB, row.id, row.size);
  if (!blob) return c.json({ error: "blob_missing" }, 404);

  // SECURITY: never let uploaded HTML/SVG/XML execute in the app origin.
  const dangerous = /html|svg|xml|javascript/i.test(row.mime_type) || /\.(html?|svg|xml|js|mjs)$/i.test(row.name);
  const encodedName = encodeURIComponent(row.name).replace(/['()]/g, "");
  c.header("Content-Type", dangerous ? "application/octet-stream" : row.mime_type);
  c.header("Content-Disposition", `${dangerous ? "attachment" : "inline"}; filename*=UTF-8''${encodedName}`);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "private, max-age=31536000, immutable");
  return c.body(blob as Uint8Array<ArrayBuffer>);
});

// DELETE /api/files/:id
filesRoutes.delete("/:id", async (c) => {
  const accountId = c.get("account").id;
  const id = c.req.param("id");
  const row = await c.env.FILES_DB.prepare(`SELECT id FROM files WHERE id = ?1 AND account_id = ?2`)
    .bind(id, accountId)
    .first<{ id: string }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  await c.env.FILES_DB.batch([
    c.env.FILES_DB.prepare(`DELETE FROM file_chunks WHERE file_id = ?1`).bind(id),
    c.env.FILES_DB.prepare(`DELETE FROM files WHERE id = ?1 AND account_id = ?2`).bind(id, accountId),
  ]);
  return c.json({ ok: true });
});
