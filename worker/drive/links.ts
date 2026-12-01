// ─────────────────────────────────────────────────────────────────────────────
// links.ts — pure helpers that tie notes to Drive files (no I/O, unit-tested).
//
// A note links a Drive file with a stable URL built from the file's Drive path:
//   /Attachments/My note/photo (2).png  →  /api/drive/file/Attachments/My%20note/photo%20%282%29.png
// Each path segment is percent-encoded (parentheses too, so the URL is safe inside Markdown `( … )`).
// ─────────────────────────────────────────────────────────────────────────────

export const DRIVE_FILE_PREFIX = "/api/drive/file";
export const ATTACHMENTS_ROOT = "/Attachments";

function encodeSegment(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
}

/** Drive path ("/a/b.png") → stable URL ("/api/drive/file/a/b.png"). */
export function driveFileUrl(path: string): string {
  return DRIVE_FILE_PREFIX + path.split("/").filter(Boolean).map(encodeSegment).map((s) => "/" + s).join("");
}

/** Encoded URL path tail ("/a/b%20c.png") → Drive path ("/a/b c.png"); null when malformed. */
export function decodeDrivePath(encodedTail: string): string | null {
  try {
    const segs = encodedTail.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
    if (!segs.length || segs.some((s) => !s || s === "." || s === ".." || s.includes("/"))) return null;
    return "/" + segs.join("/");
  } catch {
    return null;
  }
}

// A link ends at whitespace, a closing paren / bracket, a quote, <, >, a query or a fragment.
const LINK_RE = /\/api\/drive\/file((?:\/[^\s)"'<>?#\]]+)+)/g;

/** Every Drive path a note's Markdown links to, in order of first appearance. */
export function linkedDrivePaths(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(LINK_RE)) {
    const p = decodeDrivePath(m[1]);
    if (p) out.add(p);
  }
  return [...out];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite links after a Drive file or folder moved from `from` to `to`:
 * the exact file URL, and every URL below it when a folder moved.
 * Returns the new content (unchanged string when nothing matched).
 */
export function rewriteDriveLinks(content: string, from: string, to: string): string {
  const oldUrl = driveFileUrl(from);
  const newUrl = driveFileUrl(to);
  if (oldUrl === newUrl || !content.includes(oldUrl)) return content;
  const re = new RegExp(escapeRe(oldUrl) + "(?=[/\\s)\"'<>?#\\]]|$)", "g");
  return content.replace(re, newUrl);
}

/** A note title made safe as one Drive folder name. */
export function sanitizeSegment(name: string, fallback = "Untitled"): string {
  let s = String(name ?? "")
    .replace(/[\/\\\x00-\x1f\x7f]+/g, " ")
    .replace(/[<>:"|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
  if (s.length > 120) s = s.slice(0, 120).trim();
  return s || fallback;
}

/** File-manager style collision names: "a.png", "a (2).png", "a (3).png" … */
export function candidateName(name: string, n: number): string {
  if (n <= 1) return name;
  const dot = name.lastIndexOf(".");
  const hasExt = dot > 0 && dot < name.length - 1;
  const base = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : "";
  return `${base} (${n})${ext}`;
}

/** First collision-free name given the names already in the folder (case-insensitive like most file systems). */
export function uniqueName(name: string, existing: Iterable<string>): string {
  const taken = new Set([...existing].map((s) => s.toLowerCase()));
  for (let n = 1; n < 10000; n++) {
    const c = candidateName(name, n);
    if (!taken.has(c.toLowerCase())) return c;
  }
  return candidateName(name, Date.now());
}

/** Markdown for a Drive file: image syntax for images, a link otherwise. */
export function driveMarkdown(path: string, mime: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const label = name.replace(/[\[\]\\]/g, "");
  const url = driveFileUrl(path);
  // SVG is served as a download (never rendered in the app origin), so it gets a plain link.
  const isSvg = /svg/i.test(mime) || /\.svg$/i.test(name);
  const isImage = !isSvg && (/^image\//i.test(mime) || /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(name));
  return isImage ? `![${label}](${url})` : `[${label}](${url})`;
}
