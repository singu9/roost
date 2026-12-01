import { Hono } from "hono";
import type { AppEnv } from "./auth";
import { requireAuth } from "./auth";
import { newId, now } from "./util";
import * as store from "./drive/store";
import { ATTACHMENTS_ROOT, driveFileUrl, rewriteDriveLinks, sanitizeSegment, uniqueName } from "./drive/links";
import { afterContentChange, notifySyncHub } from "./notes";

/**
 * Note attachments ARE Drive files. An upload from a note (paperclip, paste, drag & drop) is written
 * through the Drive store to `/Attachments/<note title>/<file name>` in roost-files (`nodes` + `chunks`),
 * so it shows in the Drive tab and over WebDAV and can be renamed, moved and deleted there.
 * The note gets a Markdown link to the stable URL `/api/drive/file/<path>`.
 *
 * 5 MB cap per request: the Free plan gives only 10 ms of CPU per invocation, so keep single-request
 * buffering small. Larger files go through the Drive's chunked upload and are linked with "Insert from Drive".
 */
export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;

export const attachmentRoutes = new Hono<AppEnv>();
attachmentRoutes.use("*", requireAuth);

/** The folder for a note's attachments, created on demand. */
async function attachmentFolder(db: D1Database, noteTitle: string): Promise<string> {
  await store.mkdirp(db, ATTACHMENTS_ROOT);
  const want = store.joinPath(ATTACHMENTS_ROOT, sanitizeSegment(noteTitle));
  const existing: any = await store.getNode(db, want);
  if (existing && !existing.is_folder) {
    // A file squats on the folder name: use the next free folder name instead.
    const names = (await store.listChildren(db, ATTACHMENTS_ROOT)).map((r: any) => r.name as string);
    const alt = store.joinPath(ATTACHMENTS_ROOT, uniqueName(store.baseName(want), names));
    await store.createFolder(db, alt);
    return alt;
  }
  if (!existing) await store.createFolder(db, want);
  return want;
}

function safeFileName(name: string): string {
  const s = sanitizeSegment(name, "file").slice(0, 180);
  return s || "file";
}

// POST /api/files — multipart/form-data with a "file" field (+ optional "note_id"). Saves a Drive file.
attachmentRoutes.post("/", async (c) => {
  const accountId = c.get("account").id;
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "file_required" }, 400);
  if (file.size === 0) return c.json({ error: "empty_file" }, 400);
  if (file.size > MAX_ATTACHMENT_SIZE) return c.json({ error: "file_too_large", max_bytes: MAX_ATTACHMENT_SIZE }, 413);

  const noteIdRaw = form?.get("note_id");
  const noteId = typeof noteIdRaw === "string" && noteIdRaw ? noteIdRaw : null;
  let title = "Unsorted";
  if (noteId) {
    const note = await c.env.DB.prepare(`SELECT id, title FROM notes WHERE id = ?1 AND account_id = ?2`)
      .bind(noteId, accountId)
      .first<{ id: string; title: string }>();
    if (!note) return c.json({ error: "note_not_found" }, 400);
    title = note.title || "Untitled";
  }

  const db = c.env.FILES_DB;
  try {
    const folder = await attachmentFolder(db, title);
    const names = (await store.listChildren(db, folder)).map((r: any) => r.name as string);
    const name = uniqueName(safeFileName(file.name || "file"), names);
    const path = store.joinPath(folder, name);
    const mime = file.type || store.guessMime(name);
    const bytes = new Uint8Array(await file.arrayBuffer());
    await store.writeFile(db, path, bytes, mime);
    return c.json({ file: { path, url: driveFileUrl(path), name, mime_type: mime, size: bytes.byteLength } }, 201);
  } catch (err) {
    if (err instanceof store.StoreError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
});

/**
 * After a Drive file or folder moved / was renamed (web UI or WebDAV), rewrite the links in every
 * note that pointed at the old path so nothing breaks silently. Each rewritten note gets a version
 * snapshot and a normal version bump (an editor that has the note open sees a conflict and reloads).
 */
export async function relinkNotes(env: Env, from: string, to: string): Promise<number> {
  const oldUrl = driveFileUrl(from);
  if (oldUrl === driveFileUrl(to)) return 0;
  const { results } = await env.DB.prepare(
    // instr(), not LIKE: D1 rejects LIKE patterns over 50 bytes.
    `SELECT id, account_id, title, content, version FROM notes WHERE instr(content, ?1) > 0 LIMIT 500`,
  )
    .bind(oldUrl)
    .all<{ id: string; account_id: string; title: string; content: string; version: number }>();
  let changed = 0;
  for (const n of results ?? []) {
    const next = rewriteDriveLinks(n.content, from, to);
    if (next === n.content) continue;
    const ts = now();
    const res = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO note_versions (id, note_id, account_id, version, title, content, source, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'drive', ?7)`,
      ).bind(newId(), n.id, n.account_id, n.version, n.title, n.content, ts),
      env.DB.prepare(
        `UPDATE notes SET content = ?2, version = version + 1, updated_at = ?3 WHERE id = ?1 AND version = ?4`,
      ).bind(n.id, next, ts, n.version),
    ]);
    if (!res[1]?.meta.changes) continue; // edited concurrently: leave it (the link shows as broken)
    changed++;
    try {
      await afterContentChange(env, n.account_id, n.id, next);
    } catch (err) {
      console.error("[attachments] afterContentChange failed", err);
    }
    await notifySyncHub(env, n.account_id, n.id, "update");
  }
  return changed;
}
