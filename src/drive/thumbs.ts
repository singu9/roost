/*
 * Client-side thumbnails for Drive media (no server-side resizing: Cloudflare Free friendly).
 *  - images: the file is fetched once through the authenticated /api/drive/file route, decoded by
 *    the browser in an <img>, scaled onto a canvas and kept as a small JPEG object URL;
 *  - videos: a muted <video preload="metadata"> is seeked to ~0.1 s (the server answers HTTP Range
 *    requests, so only the needed bytes travel) and the frame is captured onto a canvas;
 *  - SVG is only ever shown through <img> (scripts never run there), from a blob typed image/svg+xml,
 *    because the server deliberately sends SVG as an octet-stream attachment.
 * Results live in an in-memory LRU of object URLs, shared by the Drive and the editor's
 * "Insert from Drive" picker, so navigating back and forth does not download again.
 */
import { driveFileUrl } from "../../worker/drive/links";

export const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);
export const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
export const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba"]);
/** Images larger than this keep their icon (no thumbnail download). */
export const THUMB_MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const THUMB_PX = 360; // longest side of a stored thumbnail

export interface ThumbItem {
  name: string;
  path: string;
  type?: string;
  size: number;
  mime?: string;
  updated_at?: number;
}

export type MediaKind = "image" | "video" | "audio" | "pdf" | null;

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

/** What kind of media a file is, from its extension first and its stored mime second. */
export function mediaKind(item: { name: string; mime?: string; type?: string }): MediaKind {
  if (item.type === "folder") return null;
  const ext = extOf(item.name);
  const mime = (item.mime || "").toLowerCase();
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return null;
}

export const isSvg = (item: { name: string; mime?: string }) =>
  extOf(item.name) === "svg" || /svg/i.test(item.mime || "");

/** "image" / "video" when the item gets a thumbnail, else null (icon only). */
export function thumbKind(item: ThumbItem): "image" | "video" | null {
  const kind = mediaKind(item);
  if (kind === "image") return item.size > 0 && item.size <= THUMB_MAX_IMAGE_BYTES ? "image" : null;
  if (kind === "video") return item.size > 0 ? "video" : null;
  return null;
}

/* ── cache ─────────────────────────────────────────────────────────────── */

const MAX_ENTRIES = 400;
const cache = new Map<string, Promise<string | null>>();
const ready = new Map<string, string | null>();

const keyOf = (it: ThumbItem) => `${it.path}|${it.size}|${it.updated_at ?? 0}`;

function remember(key: string, p: Promise<string | null>) {
  cache.set(key, p);
  p.then((url) => {
    if (cache.get(key) === p) ready.set(key, url);
  });
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value as string;
    const url = ready.get(oldest);
    if (url) URL.revokeObjectURL(url);
    cache.delete(oldest);
    ready.delete(oldest);
  }
}

/** A thumbnail already generated for this item (sync), so re-renders show it without a flash. */
export function peekThumb(item: ThumbItem): string | null | undefined {
  const key = keyOf(item);
  if (!ready.has(key)) return undefined;
  // LRU touch
  const p = cache.get(key);
  if (p) {
    cache.delete(key);
    cache.set(key, p);
  }
  return ready.get(key);
}

/** Object URL of the item's thumbnail (null when it cannot be made). */
export function getThumb(item: ThumbItem): Promise<string | null> {
  const key = keyOf(item);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const kind = thumbKind(item);
  const p = !kind
    ? Promise.resolve(null)
    : kind === "image"
      ? limit(imageQueue, () => makeImageThumb(item))
      : limit(videoQueue, () => makeVideoThumb(item));
  remember(key, p);
  return p;
}

/* ── concurrency ───────────────────────────────────────────────────────── */

interface Queue {
  max: number;
  active: number;
  waiting: (() => void)[];
}
const imageQueue: Queue = { max: 4, active: 0, waiting: [] };
const videoQueue: Queue = { max: 2, active: 0, waiting: [] };

async function limit<T>(q: Queue, job: () => Promise<T>): Promise<T> {
  if (q.active >= q.max) await new Promise<void>((res) => q.waiting.push(res));
  q.active++;
  try {
    return await job();
  } finally {
    q.active--;
    q.waiting.shift()?.();
  }
}

/* ── generators ────────────────────────────────────────────────────────── */

function scaledCanvas(w: number, h: number): HTMLCanvasElement {
  const s = Math.min(1, THUMB_PX / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  return c;
}

function canvasToUrl(c: HTMLCanvasElement, type = "image/jpeg"): Promise<string | null> {
  return new Promise((res) => {
    try {
      c.toBlob((b) => res(b ? URL.createObjectURL(b) : null), type, 0.82);
    } catch {
      res(null);
    }
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("decode"));
    img.src = src;
  });
}

async function makeImageThumb(item: ThumbItem): Promise<string | null> {
  let full: string | null = null;
  try {
    const r = await fetch(driveFileUrl(item.path), { credentials: "same-origin" });
    if (!r.ok) return null;
    let blob = await r.blob();
    // The server sends SVG as an attachment; give the blob its real type so <img> renders it (never inline).
    if (isSvg(item)) blob = new Blob([blob], { type: "image/svg+xml" });
    full = URL.createObjectURL(blob);
    const img = await loadImage(full);
    const w = img.naturalWidth || THUMB_PX;
    const h = img.naturalHeight || THUMB_PX;
    // Small, non-animated rasters are fine as they are; GIFs keep their animation.
    if (extOf(item.name) === "gif" || (Math.max(w, h) <= THUMB_PX && blob.size < 200 * 1024)) return full;
    const c = scaledCanvas(w, h);
    const ctx = c.getContext("2d");
    if (!ctx) return full;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const transparent = /png|webp|svg|ico|avif|gif/.test(extOf(item.name));
    const small = await canvasToUrl(c, transparent ? "image/png" : "image/jpeg");
    if (!small) return full;
    URL.revokeObjectURL(full);
    return small;
  } catch {
    if (full) URL.revokeObjectURL(full);
    return null;
  }
}

function makeVideoThumb(item: ThumbItem): Promise<string | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    let done = false;
    const finish = (url: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute("src");
      try {
        v.load(); // release the connection
      } catch {
        /* ignore */
      }
      resolve(url);
    };
    const timer = setTimeout(() => finish(null), 20000);
    v.muted = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.onerror = () => finish(null);
    v.onloadedmetadata = () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      try {
        v.currentTime = d > 0 ? Math.min(0.1, d / 2) : 0.1;
      } catch {
        finish(null);
      }
    };
    v.onseeked = async () => {
      if (!v.videoWidth || !v.videoHeight) return finish(null);
      const c = scaledCanvas(v.videoWidth, v.videoHeight);
      const ctx = c.getContext("2d");
      if (!ctx) return finish(null);
      try {
        ctx.drawImage(v, 0, 0, c.width, c.height);
      } catch {
        return finish(null);
      }
      finish(await canvasToUrl(c));
    };
    v.src = driveFileUrl(item.path);
  });
}

/* ── DOM hydration ─────────────────────────────────────────────────────── */

/**
 * Fill every `[data-thumb-path]` element under `root` with its thumbnail once it scrolls into view.
 * `lookup(path)` returns the item. Returns a function that stops observing.
 */
export function hydrateThumbs(root: Element, lookup: (path: string) => ThumbItem | undefined): () => void {
  const els = [...root.querySelectorAll<HTMLElement>("[data-thumb-path]")].filter((el) => !el.dataset.thumbDone);
  if (!els.length) return () => {};
  const fill = (el: HTMLElement) => {
    if (el.dataset.thumbDone) return;
    el.dataset.thumbDone = "1";
    const item = lookup(el.dataset.thumbPath || "");
    if (!item) return;
    getThumb(item).then((url) => {
      if (url && el.isConnected) placeThumb(el, url);
    });
  };
  if (typeof IntersectionObserver === "undefined") {
    els.forEach(fill);
    return () => {};
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        fill(e.target as HTMLElement);
      }
    },
    { rootMargin: "200px" },
  );
  els.forEach((el) => io.observe(el));
  return () => io.disconnect();
}

/** Put the thumbnail <img> into its holder (the icon underneath stays as the fallback). */
export function placeThumb(el: HTMLElement, url: string) {
  if (el.querySelector("img.thumb-img")) return;
  const img = document.createElement("img");
  img.className = "thumb-img";
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.draggable = false;
  img.onload = () => el.classList.add("has-thumb");
  img.onerror = () => {
    img.remove();
    el.classList.remove("has-thumb");
  };
  img.src = url;
  el.appendChild(img);
}

/** Markup for an already-cached thumbnail (used while rendering HTML strings). */
export function thumbImgHtml(url: string): string {
  return `<img class="thumb-img" alt="" draggable="false" src="${url.replace(/"/g, "&quot;")}">`;
}
