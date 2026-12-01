// ─────────────────────────────────────────────────────────────────────────────
// serve.ts — one response builder for every route that hands out Drive file bytes
// (/api/drive/download, /api/drive/file/*, WebDAV GET/HEAD, /s/<slug>/file/*).
// Supports HTTP Range (206 / 416, Accept-Ranges: bytes) so video and audio can seek
// and Safari can play, reading only the chunk rows a range needs.
// SECURITY (from Notetion's attachment handler): never let uploaded HTML/SVG/XML/JS
// execute in the app origin, which also serves the signed-in notes UI.
// ─────────────────────────────────────────────────────────────────────────────
import * as store from "./store";
import { isDangerousType, parseRange } from "./range";

export interface ServeOptions {
  cacheControl?: string;
  /** Extra headers (e.g. Last-Modified for WebDAV). */
  headers?: Record<string, string>;
}

/** Content type to send: the stored mime, or a guess from the extension when the stored one is generic. */
export function contentTypeFor(node: any): string {
  const stored = String(node.mime || "");
  if (!stored || stored === "application/octet-stream") return store.guessMime(node.name);
  return stored;
}

export async function serveFile(request: Request, db: D1Database, node: any, opts: ServeOptions = {}): Promise<Response> {
  const size = Number(node.size) || 0;
  const mime = contentTypeFor(node);
  const dangerous = isDangerousType(mime, String(node.name));
  const etag = `"${node.size}-${node.updated_at}"`;
  const headers: Record<string, string> = {
    "content-type": dangerous ? "application/octet-stream" : mime,
    "content-disposition": `${dangerous ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(node.name)}`,
    "cache-control": opts.cacheControl ?? "private, no-cache",
    "accept-ranges": "bytes",
    etag,
    "x-content-type-options": "nosniff",
    ...(opts.headers || {}),
  };
  const head = request.method.toUpperCase() === "HEAD";

  // If-Range: only honour the Range header while the file is unchanged.
  const ifRange = request.headers.get("if-range");
  const rangeHeader = ifRange && ifRange.trim() !== etag ? null : request.headers.get("range");
  const range = parseRange(rangeHeader, size);

  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes", "cache-control": headers["cache-control"] },
    });
  }
  if (range) {
    const len = range.end - range.start + 1;
    headers["content-range"] = `bytes ${range.start}-${range.end}/${size}`;
    headers["content-length"] = String(len);
    if (head) return new Response(null, { status: 206, headers });
    const body = await store.readRangeBody(db, node, range);
    return new Response(body as BodyInit, { status: 206, headers });
  }
  headers["content-length"] = String(size);
  if (head) return new Response(null, { status: 200, headers });
  const body = size ? await store.readRangeBody(db, node, { start: 0, end: size - 1 }) : new Uint8Array(0);
  return new Response(body as BodyInit, { status: 200, headers });
}

/** Look up a file node (404 / 400 as StoreError) and serve it. */
export async function serveDrivePath(request: Request, db: D1Database, path: string, opts: ServeOptions = {}): Promise<Response> {
  const node: any = await store.getNode(db, path);
  if (!node) throw new store.StoreError("Not found", 404);
  if (node.is_folder) throw new store.StoreError("Is a folder", 400);
  return serveFile(request, db, node, opts);
}
