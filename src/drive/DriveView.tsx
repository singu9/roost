import { useEffect, useRef } from "preact/hooks";
import { locale } from "../i18n";
import { mountDrive } from "./drive";
import { dt } from "./strings";
import "./drive.css";

/**
 * The Drive section: d1-driver's file manager (sidebar with upload / new folder / storage ring /
 * WebDAV help, and a main area with breadcrumbs, filter, sort, grid/list view, bulk bar, context menu,
 * modals, drag & drop and an upload tray). The markup below mirrors d1-driver's public/index.html;
 * the behaviour lives in ./drive.ts (a port of d1-driver's public/app.js).
 */
export function DriveView() {
  const lang = locale.value;
  return <DriveInner key={lang} />;
}

function DriveInner() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
    return mountDrive(root.current);
  }, []);

  return (
    <div class="dv-app" ref={root}>
      <svg width="0" height="0" style="position:absolute" aria-hidden="true">
        <defs>
          <linearGradient id="dv-lg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="var(--accent)" />
            <stop offset="1" stop-color="var(--accent)" stop-opacity="0.65" />
          </linearGradient>
        </defs>
      </svg>

      {/* ── Sidebar ─────────────────────────────────────────────── */}
      <aside class="dv-sidebar">
        <div class="dv-logo">
          <svg viewBox="0 0 24 24" width="22" height="22">
            <path d="M22 12H2M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11zM6 16h.01M10 16h.01" />
          </svg>
          <span>{dt("drive")}</span>
        </div>

        <button id="dv-btn-upload" class="btn primary dv-block">
          <svg viewBox="0 0 24 24">
            <path d="M12 16V5m0 0l-4 4m4-4l4 4M5 19h14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          {dt("uploadFiles")}
        </button>
        <input type="file" id="dv-file-input" multiple hidden />

        <button id="dv-btn-mkdir" class="btn dv-block">
          <svg viewBox="0 0 24 24">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zm9 4v5m-2.5-2.5h5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          {dt("newFolder")}
        </button>

        <div class="dv-side-spacer" />

        <div class="dv-storage dv-card">
          <svg id="dv-ring" width="84" height="84" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="42" class="dv-ring-bg" />
            <circle cx="50" cy="50" r="42" class="dv-ring-fg" id="dv-ring-fg" />
            <text x="50" y="54" text-anchor="middle" class="dv-ring-label" id="dv-ring-pct">—</text>
          </svg>
          <div class="dv-storage-meta">
            <strong id="dv-storage-used">…</strong>
            <span id="dv-storage-files">— · —</span>
            <small>{dt("storageLimit")}</small>
          </div>
        </div>

        <details class="dv-dav-help dv-card">
          <summary>{dt("davEndpoint")}</summary>
          <code id="dv-dav-url">/dav/</code>
          <p>{dt("davHelp")}</p>
        </details>
      </aside>

      {/* ── Main ────────────────────────────────────────────────── */}
      <section class="dv-main">
        <header class="dv-topbar">
          <nav id="dv-breadcrumbs" class="dv-crumbs" aria-label="Breadcrumb" />
          <div class="dv-top-actions">
            <div class="dv-search-wrap">
              <svg viewBox="0 0 24 24">
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.5-4.5" />
              </svg>
              <input id="dv-search" type="search" placeholder={dt("filterPlaceholder")} autoComplete="off" />
            </div>
            <select id="dv-sort" title={dt("sort")}>
              <option value="name-asc">{dt("sortNameAsc")}</option>
              <option value="name-desc">{dt("sortNameDesc")}</option>
              <option value="size-desc">{dt("sortLargest")}</option>
              <option value="date-desc">{dt("sortNewest")}</option>
              <option value="date-asc">{dt("sortOldest")}</option>
            </select>
            <button id="dv-btn-view" class="dv-icon-btn" title={dt("toggleView")} />
          </div>
        </header>

        <div id="dv-bulkbar" class="dv-bulkbar" hidden>
          <span id="dv-bulk-count" />
          <div class="dv-bulk-actions">
            <button id="dv-bulk-move" class="btn small">{dt("move")}</button>
            <button id="dv-bulk-delete" class="btn small danger">{dt("delete")}</button>
            <button id="dv-bulk-clear" class="btn small ghost">{dt("clear")}</button>
          </div>
        </div>

        <section id="dv-content" tabIndex={-1}>
          <div id="dv-grid" class="dv-grid" />
          <div id="dv-list-wrap" hidden>
            <table class="dv-list">
              <thead>
                <tr>
                  <th />
                  <th>{dt("colName")}</th>
                  <th>{dt("colSize")}</th>
                  <th>{dt("colModified")}</th>
                  <th />
                </tr>
              </thead>
              <tbody id="dv-list-body" />
            </table>
          </div>
          <div id="dv-empty" class="dv-empty" hidden>
            <svg viewBox="0 0 120 90" width="150">
              <path fill="none" stroke="url(#dv-lg)" stroke-width="3" stroke-dasharray="7 6" stroke-linecap="round" d="M85 62H35a18 18 0 0 1-3-36 25 25 0 0 1 48-6 16 16 0 0 1 5 42z" />
              <path stroke="url(#dv-lg)" stroke-width="3" stroke-linecap="round" d="M60 44v22m0-22l-8 8m8-8l8 8" />
            </svg>
            <p>{dt("emptyTitle")}</p>
            <small>{dt("emptyHint")}</small>
          </div>
          <div id="dv-skeleton" class="dv-skeleton-grid" hidden />
        </section>
      </section>

      {/* ── Drag & drop overlay ───────────────────────────────────── */}
      <div id="dv-drop-overlay" hidden>
        <div class="dv-drop-box">
          <svg viewBox="0 0 24 24">
            <path d="M12 16V4m0 0L7 9m5-5l5 5M4 20h16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{dt("dropHere")}</span>
        </div>
      </div>

      <div id="dv-ctxmenu" class="dv-ctxmenu" hidden />
      <div id="dv-modal-root" />
      <div id="dv-toasts" aria-live="polite" />
      <aside id="dv-upload-tray" hidden>
        <header>
          {dt("uploads")}{" "}
          <button id="dv-tray-close" class="dv-icon-btn dv-tiny" title={dt("hide")}>
            ×
          </button>
        </header>
        <div id="dv-upload-list" />
      </aside>
    </div>
  );
}
