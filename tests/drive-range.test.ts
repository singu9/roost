import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkLayoutOk, chunkSpan, isDangerousType, parseRange, sliceInChunk } from "../worker/drive/range.ts";

const CHUNK = 512 * 1024;

test("parseRange: normal, open-ended, suffix and clamped ranges", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=900-", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=-5000", 1000), { start: 0, end: 999 });
  assert.deepEqual(parseRange("bytes=500-99999", 1000), { start: 500, end: 999 });
  assert.deepEqual(parseRange("Bytes = 1-1", 1000), { start: 1, end: 1 });
});

test("parseRange: unsatisfiable ranges give 416, unusable headers are ignored", () => {
  assert.equal(parseRange("bytes=1000-", 1000), "unsatisfiable");
  assert.equal(parseRange("bytes=5000-6000", 1000), "unsatisfiable");
  assert.equal(parseRange("bytes=-0", 1000), "unsatisfiable");
  assert.equal(parseRange("bytes=0-", 0), "unsatisfiable");
  assert.equal(parseRange(null, 1000), null);
  assert.equal(parseRange("", 1000), null);
  assert.equal(parseRange("items=0-1", 1000), null);
  assert.equal(parseRange("bytes=9-3", 1000), null);
  assert.equal(parseRange("bytes=0-1,5-6", 1000), null);
  assert.equal(parseRange("bytes=abc", 1000), null);
  assert.equal(parseRange("bytes=-", 1000), null);
});

test("chunk math reads exactly the bytes of a range spanning a chunk boundary", () => {
  const size = CHUNK * 2 + 1234;
  const file = new Uint8Array(size);
  for (let i = 0; i < size; i++) file[i] = (i * 7 + 3) & 0xff;
  const chunks = [0, 1, 2].map((s) => file.slice(s * CHUNK, Math.min(size, (s + 1) * CHUNK)));
  const rows = chunks.map((c, seq) => ({ seq, n: c.length }));
  for (const range of [
    { start: CHUNK - 10, end: CHUNK + 9 },
    { start: 0, end: size - 1 },
    { start: size - 100, end: size - 1 },
    { start: CHUNK, end: CHUNK },
    { start: 5, end: CHUNK * 2 + 5 },
  ]) {
    const { first, last } = chunkSpan(range, CHUNK);
    assert.ok(chunkLayoutOk(rows.slice(first, last + 1), first, last, size, CHUNK));
    const parts: Uint8Array[] = [];
    for (let seq = first; seq <= last; seq++) {
      const [from, to] = sliceInChunk(range, seq, chunks[seq].length, CHUNK);
      parts.push(chunks[seq].subarray(from, to));
    }
    const got = Buffer.concat(parts);
    assert.equal(got.length, range.end - range.start + 1);
    assert.ok(got.equals(Buffer.from(file.subarray(range.start, range.end + 1))));
  }
  assert.deepEqual(chunkSpan({ start: CHUNK - 1, end: CHUNK }, CHUNK), { first: 0, last: 1 });
});

test("chunkLayoutOk rejects gaps and odd chunk sizes (falls back to a full read)", () => {
  const size = CHUNK + 10;
  assert.ok(chunkLayoutOk([{ seq: 0, n: CHUNK }, { seq: 1, n: 10 }], 0, 1, size, CHUNK));
  assert.ok(!chunkLayoutOk([{ seq: 0, n: CHUNK }], 0, 1, size, CHUNK));
  assert.ok(!chunkLayoutOk([{ seq: 0, n: CHUNK - 1 }, { seq: 1, n: 11 }], 0, 1, size, CHUNK));
  assert.ok(!chunkLayoutOk([{ seq: 0, n: CHUNK }, { seq: 2, n: 10 }], 0, 1, size, CHUNK));
});

test("HTML/SVG/XML/JS stay attachments; media is inline", () => {
  assert.ok(isDangerousType("image/svg+xml", "a.svg"));
  assert.ok(isDangerousType("application/octet-stream", "x.svg"));
  assert.ok(isDangerousType("text/html", "a.txt"));
  assert.ok(!isDangerousType("image/png", "a.png"));
  assert.ok(!isDangerousType("video/webm", "a.webm"));
  assert.ok(!isDangerousType("application/pdf", "a.pdf"));
});
