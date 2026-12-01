// ─────────────────────────────────────────────────────────────────────────────
// range.ts — pure helpers for HTTP Range requests on Drive files (no I/O, unit-tested).
// Files are stored as fixed-size chunk rows (seq 0..n-1, every row CHUNK_SIZE bytes
// except the last), so a byte range maps straight onto a run of chunk seqs.
// ─────────────────────────────────────────────────────────────────────────────

/** Inclusive byte range. */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Parse a Range header against a file size (RFC 9110 §14).
 *  - null      → no usable Range header: answer 200 with the whole file
 *                (absent, not "bytes", malformed, or several ranges, which we may ignore);
 *  - "unsatisfiable" → answer 416 with `Content-Range: bytes * /size`;
 *  - ByteRange → answer 206 with exactly those bytes.
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!m) return null;
  const spec = m[1].trim();
  if (spec.includes(",")) return null; // multipart ranges are not supported: send the full file
  const r = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
  if (!r || (r[1] === "" && r[2] === "")) return null;
  if (r[1] === "") {
    // suffix range: the last N bytes
    const n = Number(r[2]);
    if (!Number.isSafeInteger(n)) return null;
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(r[1]);
  const end = r[2] === "" ? Number.MAX_SAFE_INTEGER : Number(r[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (end < start) return null; // syntactically invalid → ignore the header
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/** Chunk seqs [first, last] holding the inclusive byte range. */
export function chunkSpan(range: ByteRange, chunkSize: number): { first: number; last: number } {
  return { first: Math.floor(range.start / chunkSize), last: Math.floor(range.end / chunkSize) };
}

/** The part of chunk `seq` (with `chunkLen` bytes) that falls inside the range, as [from, to) offsets into the chunk. */
export function sliceInChunk(range: ByteRange, seq: number, chunkLen: number, chunkSize: number): [number, number] {
  const chunkStart = seq * chunkSize;
  const from = Math.max(range.start, chunkStart) - chunkStart;
  const to = Math.min(range.end + 1, chunkStart + chunkLen) - chunkStart;
  return [Math.max(0, from), Math.max(0, to)];
}

/** True when the chunk lengths form the expected fixed layout for a file of `size` bytes. */
export function chunkLayoutOk(rows: { seq: number; n: number }[], first: number, last: number, size: number, chunkSize: number): boolean {
  if (rows.length !== last - first + 1) return false;
  for (let i = 0; i < rows.length; i++) {
    const seq = first + i;
    if (Number(rows[i].seq) !== seq) return false;
    const want = Math.min(chunkSize, size - seq * chunkSize);
    if (Number(rows[i].n) !== want) return false;
  }
  return true;
}

const DANGEROUS_MIME = /html|svg|xml|javascript/i;
const DANGEROUS_EXT = /\.(html?|svg|xml|js|mjs|xhtml)$/i;

/** True for types that must never render in the app origin (served as an attachment). */
export function isDangerousType(mime: string, name: string): boolean {
  return DANGEROUS_MIME.test(mime) || DANGEROUS_EXT.test(name);
}
