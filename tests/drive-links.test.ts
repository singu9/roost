import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  candidateName,
  decodeDrivePath,
  driveFileUrl,
  driveMarkdown,
  linkedDrivePaths,
  rewriteDriveLinks,
  sanitizeSegment,
  uniqueName,
} from "../worker/drive/links.ts";

test("drive file URLs encode every segment, parentheses included, and round-trip", () => {
  const p = "/Attachments/My note (draft)/photo (2).png";
  const url = driveFileUrl(p);
  assert.equal(url, "/api/drive/file/Attachments/My%20note%20%28draft%29/photo%20%282%29.png");
  assert.ok(!/[ ()]/.test(url));
  assert.equal(decodeDrivePath(url.slice("/api/drive/file".length)), p);
  assert.equal(decodeDrivePath("/a/%2E%2E/b"), null);
  assert.equal(decodeDrivePath("/a/%E0%A4%A"), null);
  assert.equal(decodeDrivePath(""), null);
});

test("linkedDrivePaths finds image and file links, ignores other URLs", () => {
  const md = [
    "![pic](/api/drive/file/Attachments/N/pic.png)",
    "[doc](/api/drive/file/Docs/a%20b.pdf \"title\")",
    "<https://example.com/api/drive/file/x> is a different thing but still a path",
    "[old](/api/files/123) [dup](/api/drive/file/Attachments/N/pic.png)",
  ].join("\n");
  assert.deepEqual(linkedDrivePaths(md), ["/Attachments/N/pic.png", "/Docs/a b.pdf", "/x"]);
});

test("rewriteDriveLinks follows a renamed file and a moved folder, without touching look-alikes", () => {
  const md = "![a](/api/drive/file/A/x.png) ![b](/api/drive/file/A/x.png.bak) [c](/api/drive/file/AB/y.txt)";
  assert.equal(
    rewriteDriveLinks(md, "/A/x.png", "/A/z.png"),
    "![a](/api/drive/file/A/z.png) ![b](/api/drive/file/A/x.png.bak) [c](/api/drive/file/AB/y.txt)",
  );
  assert.equal(
    rewriteDriveLinks(md, "/A", "/Moved/A 2"),
    "![a](/api/drive/file/Moved/A%202/x.png) ![b](/api/drive/file/Moved/A%202/x.png.bak) [c](/api/drive/file/AB/y.txt)",
  );
  assert.equal(rewriteDriveLinks(md, "/nope", "/other"), md);
});

test("note titles become safe single folder names", () => {
  assert.equal(sanitizeSegment("Trip / Plan: day 1?"), "Trip Plan day 1");
  assert.equal(sanitizeSegment("..hidden"), "hidden");
  assert.equal(sanitizeSegment("   "), "Untitled");
  assert.equal(sanitizeSegment("a\u0000b\nc"), "a b c");
  assert.ok(sanitizeSegment("x".repeat(400)).length <= 120);
});

test("collision names work like a file manager", () => {
  assert.equal(candidateName("pic.png", 1), "pic.png");
  assert.equal(candidateName("pic.png", 2), "pic (2).png");
  assert.equal(candidateName("README", 3), "README (3)");
  assert.equal(candidateName(".env", 2), ".env (2)");
  assert.equal(uniqueName("pic.png", ["PIC.png", "pic (2).png"]), "pic (3).png");
  assert.equal(uniqueName("new.txt", ["pic.png"]), "new.txt");
});

test("driveMarkdown embeds images and links other files", () => {
  assert.equal(driveMarkdown("/A/p.png", "image/png"), "![p.png](/api/drive/file/A/p.png)");
  assert.equal(driveMarkdown("/A/[x].pdf", "application/pdf"), "[x.pdf](/api/drive/file/A/%5Bx%5D.pdf)");
  assert.equal(driveMarkdown("/A/logo.svg", "image/svg+xml"), "[logo.svg](/api/drive/file/A/logo.svg)");
});

test("files schema has only the Drive tables, no comments", () => {
  const sql = readFileSync(new URL("../migrations/files/0001_init.sql", import.meta.url), "utf8");
  assert.ok(!/--|\/\*/.test(sql), "comment-free");
  const db = new DatabaseSync(":memory:");
  db.exec(sql);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r: any) => r.name);
  assert.deepEqual(tables, ["chunks", "nodes"]);
});

test("Drive subtree query (worker/drive/store.ts) matches deep and non-ASCII paths without LIKE", () => {
  const src = readFileSync(new URL("../worker/drive/store.ts", import.meta.url), "utf8");
  const sql = src.match(/"(SELECT \* FROM nodes WHERE path = \?1 OR substr[^"]*)"/)![1];
  assert.ok(!/LIKE/.test(sql));
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/files/0001_init.sql", import.meta.url), "utf8"));
  const ins = db.prepare("INSERT INTO nodes (path, parent_path, name, is_folder, created_at, updated_at) VALUES (?, '', '', 0, 0, 0)");
  const deep = "/Attachments/A very long note title about 😀 things/sub";
  for (const p of [deep, deep + "/x (2).png", deep + "/y.txt", deep + "x/other", "/Attachments/other"]) ins.run(p);
  const rows = db.prepare(sql).all(deep, deep + "/").map((r: any) => r.path);
  assert.deepEqual(rows, [deep, deep + "/x (2).png", deep + "/y.txt"]);
});
