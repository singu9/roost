// @ts-nocheck — near-verbatim port of d1-driver's public/app.js (vanilla JS), kept untyped on purpose.
/*
 * Roost Drive — frontend controller.
 * Ported from d1-driver's public/app.js. Changes from the original:
 *  - scoped to a root element (ids/classes prefixed "dv-") so it lives inside Roost's app;
 *  - API under /api/drive (Roost session auth instead of browser Basic auth);
 *  - strings go through dt() (English + Traditional Chinese);
 *  - global listeners are removed again when the Drive section is left (mountDrive returns cleanup);
 *  - the folder path is kept in the URL hash as "#drive:/path";
 *  - images and videos show real thumbnails (./thumbs.ts) and the preview pages through the folder's media.
 */
import { dt } from "./strings";
import { account } from "../store";
import { appendToCurrentNote, currentNoteId } from "../note-insert";
import { driveMarkdown, driveFileUrl } from "../../worker/drive/links";
import { hydrateThumbs, isSvg, mediaKind, peekThumb, thumbImgHtml, thumbKind } from "./thumbs";

export function mountDrive(root) {
  const $ = (s, el = root) => el.querySelector(s);
  const $$ = (s, el = root) => [...el.querySelectorAll(s)];
  const cleanups = [];
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  };
  let alive = true;

  const state = {
    path: '/',
    items: [],
    filtered: [],
    sel: new Set(),          // selected paths
    view: localStorage.getItem('roost.drive.view') || 'grid',
    sort: localStorage.getItem('roost.drive.sort') || 'name-asc',
    filter: '',
    loadedPath: null,
  };

  /* ── helpers ─────────────────────────────────────────────────────────── */

  function fmtBytes(n) {
    if (n === 0) return '0 B';
    if (!n) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return (n / 1024 ** i).toFixed(i === 0 ? 0 : 1).replace(/\.0$/, '') + ' ' + u[i];
  }

  function fmtDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    const diff = (Date.now() - ms) / 1000;
    if (diff < 60) return dt('justNow');
    if (diff < 3600) return dt('mAgo', { n: Math.floor(diff / 60) });
    if (diff < 86400) return dt('hAgo', { n: Math.floor(diff / 3600) });
    if (diff < 7 * 86400) return dt('dAgo', { n: Math.floor(diff / 86400) });
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function toast(msg, type = '') {
    const el = document.createElement('div');
    el.className = 'dv-toast ' + type;
    el.textContent = msg;
    $('#dv-toasts').appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 3200);
  }

  async function api(route, opts = {}) {
    const r = await fetch('/api/drive' + route, { credentials: 'same-origin', ...opts });
    if (r.status === 401) {
      toast(dt('signInRequired'), 'err');
      account.value = null; // back to Roost's sign-in page
      throw new Error('401');
    }
    let data = null;
    try { data = await r.json(); } catch {}
    if (!r.ok) throw new Error(data?.error || r.statusText || 'Request failed');
    return data;
  }
  const jsonReq = (route, body) =>
    api(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  function validName(name) {
    name = name.trim();
    if (!name || name === '.' || name === '..') return null;
    if (/[\\/\x00-\x1f]/.test(name) || name.length > 255) return null;
    return name;
  }

  /* ── file-type icons ─────────────────────────────────────────────────── */

  const GLYPHS = {
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M3.5 17.5l4.8-4.8a1.4 1.4 0 0 1 2 0l6.7 6.7m0 0L14.6 17a1.4 1.4 0 0 1 2 0l2.9 2.9"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.2v5.6l4.8-2.8L10 9.2z" fill="currentColor" stroke="none"/>',
    audio: '<path d="M9 18V6l11-2v12"/><circle cx="6.6" cy="18" r="2.6"/><circle cx="17.6" cy="16" r="2.6"/>',
    pdf: '<path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v4h4M8.5 13h7M8.5 16.5h7"/>',
    code: '<path d="M8.5 7L4 12l4.5 5M15.5 7L20 12l-4.5 5"/>',
    archive: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M12 3.5v4m0 2v1.5m0 2.5v2.5M9.5 20v-3.5h5V20"/>',
    doc: '<path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v4h4M8.5 12h7M8.5 15.5h7M8.5 19h4"/>',
    sheet: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 15h16M9.5 4v16M15 4v16"/>',
    slide: '<rect x="4" y="4.5" width="16" height="12" rx="2"/><path d="M12 16.5v3M8.5 21.5h7M9.5 12l2.5-4 2.5 4"/>',
    file: '<path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v4h4"/>',
  };

  const CODE_EXT = new Set(['js','mjs','ts','tsx','jsx','html','htm','css','scss','json','xml','yml','yaml','py','rb','go','rs','java','c','cpp','h','sh','bat','ps1','sql','toml','ini','conf']);
  const ARCHIVE_EXT = new Set(['zip','rar','7z','tar','gz','bz2','xz','iso','dmg']);

  function category(item) {
    if (item.type === 'folder') return 'folder';
    const ext = item.name.split('.').pop().toLowerCase();
    const m = item.mime || '';
    if (ext === 'pdf' || m === 'application/pdf') return 'pdf';
    const media = mediaKind(item);
    if (media) return media;
    if (m.startsWith('image/')) return 'image';
    if (m.startsWith('video/')) return 'video';
    if (m.startsWith('audio/')) return 'audio';
    if (CODE_EXT.has(ext)) return 'code';
    if (ARCHIVE_EXT.has(ext)) return 'archive';
    if (['doc','docx','rtf','odt'].includes(ext)) return 'doc';
    if (['xls','xlsx','csv','ods'].includes(ext)) return 'sheet';
    if (['ppt','pptx','odp'].includes(ext)) return 'slide';
    if (['txt','md','log'].includes(ext)) return 'doc';
    return 'file';
  }
  const GRAD = { folder:'g-folder', image:'g-image', video:'g-video', audio:'g-audio', pdf:'g-pdf', code:'g-code', archive:'g-archive', doc:'g-doc', sheet:'g-sheet', slide:'g-slide', file:'g-file' };

  const ftileSvg = (cat) => `<svg viewBox="0 0 24 24">${GLYPHS[cat]}</svg>`;

  const CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4 10-10"/></svg>';

  /* ── rendering ───────────────────────────────────────────────────────── */

  function applyFilterSort() {
    const f = state.filter.toLowerCase();
    let items = state.items.filter((i) => !f || i.name.toLowerCase().includes(f));
    const [key, dir] = state.sort.split('-');
    const mul = dir === 'desc' ? -1 : 1;
    items = items.slice().sort((a, b) => {
      if (key === 'size') return (a.size - b.size) * mul;
      if (key === 'date') return (a.updated_at - b.updated_at) * mul;
      return a.name.localeCompare(b.name, undefined, { numeric: true }) * mul;
    });
    // folders first
    items.sort((a, b) => (b.type === 'folder') - (a.type === 'folder'));
    state.filtered = items;
  }

  function render() {
    renderCrumbs();
    applyFilterSort();
    const items = state.filtered;
    $('#dv-empty').hidden = items.length > 0 || state.loadedPath === null;

    if (state.view === 'grid') {
      $('#dv-grid').style.display = '';
      $('#dv-list-wrap').hidden = true;
      $('#dv-grid').innerHTML = items.map(tileHtml).join('');
    } else {
      $('#dv-grid').style.display = 'none';
      $('#dv-list-wrap').hidden = false;
      $('#dv-list-body').innerHTML = items.map(rowHtml).join('');
    }
    stopThumbs();
    stopThumbs = hydrateThumbs(state.view === 'grid' ? $('#dv-grid') : $('#dv-list-body'),
      (p) => state.items.find((i) => i.path === p));
    updateBulkbar();
    $('#dv-btn-view').innerHTML = state.view === 'grid'
      ? '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15.5h16M10.5 10V20"/></svg>'
      : '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>';
  }

  let stopThumbs = () => {};

  // Icon tile; for images and videos it doubles as the thumbnail holder (icon stays as the fallback).
  function ftileHtml(item, cat) {
    const tk = item.type === 'file' ? thumbKind(item) : null;
    if (!tk) return `<div class="dv-ftile ${GRAD[cat]}">${ftileSvg(cat)}</div>`;
    const cached = peekThumb(item);
    return `<div class="dv-ftile dv-media ${GRAD[cat]} ${tk === 'video' ? 'is-video' : ''} ${cached ? 'has-thumb' : ''}"` +
      ` data-thumb-path="${escAttr(item.path)}"${cached !== undefined ? ' data-thumb-done="1"' : ''}>` +
      `${ftileSvg(cat)}${cached ? thumbImgHtml(cached) : ''}` +
      (tk === 'video' ? '<span class="dv-play-badge"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></span>' : '') +
      `</div>`;
  }

  function tileHtml(item) {
    const cat = category(item);
    const sel = state.sel.has(item.path);
    const meta = item.type === 'folder'
      ? dt('folder')
      : fmtBytes(item.size);
    return `
    <div class="dv-tile ${sel ? 'selected' : ''}" data-path="${escAttr(item.path)}" data-type="${item.type}">
      <button class="dv-pick ${sel ? 'checked' : ''}" title="${escAttr(dt('select'))}">${CHECK_SVG}</button>
      ${ftileHtml(item, cat)}
      <span class="dv-name">${escHtml(item.name)}</span>
      <span class="dv-meta">${meta}</span>
    </div>`;
  }

  function rowHtml(item) {
    const cat = category(item);
    const sel = state.sel.has(item.path);
    return `
    <tr class="dv-row ${sel ? 'selected' : ''}" data-path="${escAttr(item.path)}" data-type="${item.type}">
      <td class="dv-pick-cell"><button class="dv-pick ${sel ? 'checked' : ''}" title="${escAttr(dt('select'))}">${CHECK_SVG}</button></td>
      <td><div class="dv-cell-name">${ftileHtml(item, cat)}<span class="dv-name">${escHtml(item.name)}</span></div></td>
      <td class="dv-meta">${item.type === 'folder' ? '—' : fmtBytes(item.size)}</td>
      <td class="dv-meta">${fmtDate(item.updated_at)}</td>
      <td class="dv-meta"></td>
    </tr>`;
  }

  function escHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function escAttr(s) { return escHtml(s); }

  function renderCrumbs() {
    const parts = state.path.split('/').filter(Boolean);
    let html = `<a href="#" data-crumb="/">${escHtml(dt('home'))}</a>`;
    let acc = '';
    for (const p of parts) {
      acc += '/' + p;
      html += `<span class="sep">›</span><a href="#" data-crumb="${escAttr(acc)}">${escHtml(p)}</a>`;
    }
    $('#dv-breadcrumbs').innerHTML = html || `<span class="here">${escHtml(dt('home'))}</span>`;
  }

  async function load(path) {
    $('#dv-skeleton').hidden = false;
    $('#dv-empty').hidden = true;
    $('#dv-skeleton').innerHTML = Array.from({ length: 8 }, () => '<div class="dv-skeleton-tile"></div>').join('');
    $('#dv-grid').style.display = 'none';
    $('#dv-list-wrap').hidden = true;
    try {
      const data = await api('/list?path=' + encodeURIComponent(path));
      if (!alive) return;
      state.path = data.path || path;
      state.items = data.items;
      state.sel.clear();
      state.loadedPath = state.path;
      history.replaceState(history.state, '', '#drive:' + encodeURIComponent(state.path));
      render();
    } catch (e) {
      if (e.message !== '401') toast(e.message, 'err');
    } finally {
      if (alive) {
        $('#dv-skeleton').hidden = true;
        if (state.view === 'grid') $('#dv-grid').style.display = '';
        else $('#dv-list-wrap').hidden = false;
      }
    }
  }

  /* ── selection & bulk bar ────────────────────────────────────────────── */

  function toggleSel(path) {
    state.sel.has(path) ? state.sel.delete(path) : state.sel.add(path);
    refreshSelection();
  }
  function refreshSelection() {
    $$('.dv-tile, tr.dv-row').forEach((el) => {
      const isOn = state.sel.has(el.dataset.path);
      el.classList.toggle('selected', isOn);
      const pick = $('.dv-pick', el);
      if (pick) pick.classList.toggle('checked', isOn);
    });
    updateBulkbar();
  }
  function updateBulkbar() {
    const n = state.sel.size;
    $('#dv-bulkbar').hidden = n === 0;
    if (n) $('#dv-bulk-count').textContent = dt('itemsSelected', { n });
  }

  async function bulkDelete() {
    const n = state.sel.size;
    if (!n) return;
    const ok = await confirmModal(dt('deleteConfirmTitle', { n }), dt('deleteConfirmMsg'));
    if (!ok) return;
    let done = 0, fail = 0;
    for (const p of [...state.sel]) {
      try { await jsonReq('/delete', { path: p }); done++; }
      catch (e) { fail++; console.error(e); }
    }
    state.sel.clear();
    toast(dt('deleted', { done }) + (fail ? dt('failedCount', { fail }) : ''), fail ? 'err' : 'ok');
    await load(state.path);
    refreshUsage();
  }

  /* ── context menu ────────────────────────────────────────────────────── */

  const CM_ACTIONS = [
    { id: 'open', label: 'open', icon: '<path d="M14 4h6v6M20 4l-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>' },
    { id: 'download', label: 'download', icon: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/>' },
    { id: 'insertnote', label: 'insertIntoNote', icon: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 12v6m-3-3h6"/>', when: (items) => items.length === 1 && items[0].type === 'file' && !!currentNoteId() },
    { id: 'copylink', label: 'copyLink', icon: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.6-5.6l-1.5 1.5M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.6 5.6l1.5-1.5"/>' },
    '-',
    { id: 'rename', label: 'rename', icon: '<path d="M15 5l4 4L8 20H4v-4L15 5zM13 7l4 4"/>' },
    { id: 'move', label: 'moveTo', icon: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zm6 5h6m0 0l-2.5-2.5M15 12l-2.5 2.5"/>' },
    { id: 'copyto', label: 'copyTo', icon: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>' },
    '-',
    { id: 'delete', label: 'delete', icon: '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0l1 13a1 1 0 0 0 1 .9h8a1 1 0 0 0 1-.9L18 7M10 11v6M14 11v6"/>', destructive: true },
  ];

  function openCtxMenu(x, y, items) {
    const menu = $('#dv-ctxmenu');
    menu.innerHTML = CM_ACTIONS.filter((a) => a === '-' || !a.when || a.when(items)).map((a) =>
      a === '-' ? '<hr>' :
      `<button data-act="${a.id}" class="${a.destructive ? 'destructive' : ''}">
         <svg viewBox="0 0 24 24">${a.icon}</svg>${escHtml(dt(a.label))}</button>`).join('');
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.min(x, innerWidth - r.width - 10) + 'px';
    menu.style.top = Math.min(y, innerHeight - r.height - 10) + 'px';
    menu.onclick = async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      hideCtxMenu();
      await handleAction(btn.dataset.act, items);
    };
  }
  function hideCtxMenu() { const m = $('#dv-ctxmenu'); if (m) m.hidden = true; }

  async function handleAction(act, items) {
    const one = items.length === 1 ? items[0] : null;
    try {
      switch (act) {
        case 'open':
          if (one) openItem(one);
          break;
        case 'download':
          for (const it of items) if (it.type === 'file') downloadFile(it.path);
          break;
        case 'insertnote':
          if (one && one.type === 'file') {
            const title = await appendToCurrentNote(driveMarkdown(one.path, one.mime || ''));
            toast(dt('insertedIntoNote', { title: title || '…' }), 'ok');
          }
          break;
        case 'copylink':
          if (one && one.type === 'file') {
            const url = location.origin + '/api/drive/download?path=' + encodeURIComponent(one.path);
            await navigator.clipboard.writeText(url);
            toast(dt('linkCopied'), 'ok');
          }
          break;
        case 'rename': {
          if (!one) break;
          const name = await promptModal(dt('rename'), one.name, (v) =>
            validName(v) ? '' : dt('invalidName'));
          if (name && name !== one.name) {
            await jsonReq('/move', { from: one.path, to: joinName(parentOf(one.path), name) });
            toast(dt('renamed'), 'ok');
            await load(state.path);
          }
          break;
        }
        case 'move': {
          const what = items.length > 1 ? dt('nItems', { n: items.length }) : '“' + items[0].name + '”';
          const dest = await folderPickerModal(dt('moveTitle', { what }));
          if (dest === null || dest === undefined) break;
          for (const it of items) {
            const target = dest === '/' ? '/' + it.name : dest + '/' + it.name;
            await jsonReq('/move', { from: it.path, to: target });
          }
          toast(dt('moved'), 'ok');
          state.sel.clear();
          await load(state.path);
          break;
        }
        case 'copyto': {
          const what = items.length > 1 ? dt('nItems', { n: items.length }) : '“' + items[0].name + '”';
          const dest = await folderPickerModal(dt('copyTitle', { what }));
          if (dest === null || dest === undefined) break;
          for (const it of items) {
            const target = dest === '/' ? '/' + it.name : dest + '/' + it.name;
            await jsonReq('/copy', { from: it.path, to: target });
          }
          toast(dt('copied'), 'ok');
          await load(state.path);
          refreshUsage();
          break;
        }
        case 'delete':
          state.sel = new Set(items.map((i) => i.path));
          refreshSelection();
          await bulkDelete();
          break;
      }
    } catch (e) { if (e.message !== '401') toast(e.message, 'err'); }
  }

  function parentOf(p) { return p.slice(0, p.lastIndexOf('/')) || '/'; }
  function joinName(dir, name) { return dir === '/' ? '/' + name : dir + '/' + name; }

  function downloadFile(path) {
    const a = document.createElement('a');
    a.href = '/api/drive/download?path=' + encodeURIComponent(path);
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function openItem(item) {
    if (item.type === 'folder') { load(item.path); return; }
    previewItem(item);
  }

  /* ── modals ──────────────────────────────────────────────────────────── */

  function buildModal(title, bodyEl, actions) {
    const back = document.createElement('div');
    back.className = 'dv-modal-back';
    back.innerHTML = `<div class="dv-modal" role="dialog" aria-modal="true"><h3></h3><div class="body"></div><div class="actions"></div></div>`;
    $('h3', back).textContent = title;
    $('.body', back).appendChild(bodyEl);
    const actRow = $('.actions', back);
    for (const a of actions) {
      const b = document.createElement('button');
      b.className = 'btn small ' + (a.cls || 'ghost');
      b.textContent = a.label;
      b.onclick = () => (a.onClick ? a.onClick(back, close) : close(undefined));
      actRow.appendChild(b);
    }
    function close(result) {
      document.removeEventListener('keydown', escKey);
      back.remove();
      back._resolve(result);
    }
    back._close = close;
    const escKey = (e) => { if (e.key === 'Escape' && back.isConnected) close(undefined); };
    document.addEventListener('keydown', escKey);
    cleanups.push(() => document.removeEventListener('keydown', escKey));
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(undefined); });
    $('#dv-modal-root').appendChild(back);
    return new Promise((res) => { back._resolve = res; });
  }

  function promptModal(title, initial = '', validate) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `<input type="text" spellcheck="false">`;
    const input = $('input', wrap);
    input.value = initial;
    const err = document.createElement('p');
    err.className = 'msg dv-err';
    wrap.appendChild(err);
    setTimeout(() => { input.focus(); input.select(); });
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        const v = input.value.trim();
        const problem = validate?.(v);
        if (problem) { err.textContent = problem; return; }
        wrap.closest('.dv-modal-back')?._close?.(v);
      }
    };
    return buildModal(title, wrap, [
      { label: dt('cancel') },
      { label: dt('save'), cls: 'primary', onClick: (back, close) => {
        const v = input.value.trim();
        const problem = validate?.(v);
        if (problem) { err.textContent = problem; return; }
        close(v);
      } },
    ]);
  }

  function confirmModal(title, msg) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `<p class="msg"></p>`;
    $('p', wrap).textContent = msg;
    return buildModal(title, wrap, [
      { label: dt('cancel') },
      { label: dt('delete'), cls: 'danger', onClick: (back, close) => close(true) },
    ]).then((v) => v === true);
  }

  async function folderPickerModal(title) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <input type="search" placeholder="${escAttr(dt('filterFolders'))}">
      <div class="dv-folder-pick"></div>`;
    let folders = [];
    let chosen = state.path;
    try { folders = (await api('/dirs')).folders; } catch { folders = ['/']; }

    function paint(filter = '') {
      const list = folders.filter((f) => !filter || f.toLowerCase().includes(filter.toLowerCase()));
      $('.dv-folder-pick', wrap).innerHTML =
        list.map((f) => `
          <label class="${f === chosen ? 'sel' : ''}" data-f="${escAttr(f)}">
            <input type="radio" name="fpick" ${f === chosen ? 'checked' : ''}>
            <svg viewBox="0 0 24 24">${GLYPHS.folder}</svg>
            <span>${escHtml(f === '/' ? dt('root') : f)}</span>
          </label>`).join('') || `<p class="msg">${escHtml(dt('noMatch'))}</p>`;
      $$('.dv-folder-pick label', wrap).forEach((lab) => {
        lab.onclick = () => { chosen = lab.dataset.f; paint($('input[type=search]', wrap).value); };
      });
    }
    paint();
    $('input[type=search]', wrap).oninput = (e) => paint(e.target.value);

    const result = await buildModal(title, wrap, [
      { label: dt('cancel') },
      { label: dt('choose'), cls: 'primary', onClick: (back, close) => close(chosen) },
    ]);
    return result;   // string or undefined(cancel)
  }

  /* ── preview ─────────────────────────────────────────────────────────── */

  const TEXT_EXT = new Set(['txt','md','markdown','log','json','csv','yml','yaml','xml','ini','conf','toml','env','gitignore']);
  const PREV_ICON = '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>';
  const NEXT_ICON = '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>';

  const isMedia = (it) => it.type === 'file' && ['image', 'video', 'audio'].includes(mediaKind(it));

  async function previewItem(item) {
    // Prev/next pages through the media of the folder in its current sort/filter order.
    const media = isMedia(item) ? state.filtered.filter(isMedia) : [item];
    let index = Math.max(0, media.findIndex((i) => i.path === item.path));
    let current = item;
    let blobUrl = null;   // SVG preview blob, revoked on navigation/close

    const body = document.createElement('div');
    body.className = 'dv-preview-body';
    body.innerHTML = `
      <div class="dv-preview-stage"></div>
      <div class="dv-preview-name"></div>
      ${media.length > 1 ? `<button class="dv-nav prev" title="${escAttr(dt('previous'))}" aria-label="${escAttr(dt('previous'))}">${PREV_ICON}</button>
      <button class="dv-nav next" title="${escAttr(dt('next'))}" aria-label="${escAttr(dt('next'))}">${NEXT_ICON}</button>` : ''}`;
    const stage = $('.dv-preview-stage', body);

    function stopMedia() {
      $$('video, audio', stage).forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch {} });
      if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
    }

    async function show(it) {
      stopMedia();
      current = it;
      const cat = category(it);
      const kind = mediaKind(it);
      const url = driveFileUrl(it.path);
      const h3 = body.closest('.dv-modal')?.querySelector('h3');
      if (h3) h3.textContent = it.name;
      $('.dv-preview-name', body).textContent =
        `${it.name} · ${fmtBytes(it.size)}` + (media.length > 1 ? ` · ${index + 1} / ${media.length}` : '');
      stage.className = 'dv-preview-stage kind-' + (kind || cat);
      stage.innerHTML = '';
      try {
        if (kind === 'image') {
          let src = url;
          if (isSvg(it)) {
            // Served as an attachment on purpose; render it only through <img> from a typed blob.
            const blob = await fetch(url, { credentials: 'same-origin' }).then((r) => r.blob());
            if (current !== it) return;
            blobUrl = URL.createObjectURL(new Blob([blob], { type: 'image/svg+xml' }));
            src = blobUrl;
          }
          const img = document.createElement('img');
          img.className = 'dv-preview-img fit';
          img.alt = it.name;
          img.title = dt('clickToZoom');
          img.src = src;
          img.onclick = () => { img.classList.toggle('fit'); stage.classList.toggle('zoomed'); };
          img.onerror = () => { stage.innerHTML = `<p class="msg">${escHtml(dt('noPreview'))}</p>`; };
          stage.appendChild(img);
        } else if (kind === 'video') {
          const v = document.createElement('video');
          v.controls = true; v.playsInline = true; v.preload = 'metadata';
          v.src = url;
          stage.appendChild(v);
          v.play().catch(() => {});
        } else if (kind === 'audio') {
          const a = document.createElement('audio');
          a.controls = true; a.preload = 'metadata';
          a.src = url;
          stage.innerHTML = `<div class="dv-ftile g-audio dv-audio-art">${ftileSvg('audio')}</div>`;
          stage.appendChild(a);
          a.play().catch(() => {});
        } else if (kind === 'pdf') {
          stage.innerHTML = `<iframe class="dv-preview-pdf" title="${escAttr(it.name)}"></iframe>`;
          $('iframe', stage).src = url;
        } else if (TEXT_EXT.has(ext(it.name)) || (it.mime || '').startsWith('text/') ||
                   ['json','javascript','typescript','css','html','markdown','xml','yaml'].some((t) => (it.mime || '').includes(t))) {
          if (it.size <= 512 * 1024) {
            const text = await fetch(url, { credentials: 'same-origin' }).then((r) => r.text());
            if (current !== it) return;
            stage.innerHTML = `<pre></pre>`;
            $('pre', stage).textContent = text;
          } else {
            stage.innerHTML = `<p class="msg">${escHtml(dt('textTooLarge'))}</p>`;
          }
        } else {
          stage.innerHTML = `<p class="msg">${escHtml(dt('noPreview'))}</p>`;
        }
      } catch {
        stage.innerHTML = `<p class="msg">${escHtml(dt('noPreview'))}</p>`;
      }
    }

    const step = (d) => {
      if (media.length < 2) return;
      index = (index + d + media.length) % media.length;
      show(media[index]);
    };
    $('.dv-nav.prev', body)?.addEventListener('click', () => step(-1));
    $('.dv-nav.next', body)?.addEventListener('click', () => step(1));
    const arrows = (e) => {
      if (!body.isConnected) return;
      if (e.target.matches?.('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    };
    document.addEventListener('keydown', arrows);
    cleanups.push(() => document.removeEventListener('keydown', arrows));

    const done = buildModal(item.name, body, [
      { label: dt('download'), cls: 'primary', onClick: () => downloadFile(current.path) },
      { label: dt('close') },
    ]);
    body.closest('.dv-modal')?.classList.add('dv-modal-preview');
    show(item);
    await done;
    document.removeEventListener('keydown', arrows);
    stopMedia();
  }

  function ext(name) { return (name.split('.').pop() || '').toLowerCase(); }

  /* ── uploads ─────────────────────────────────────────────────────────── */

  const PIECE_SIZE = 4 * 1024 * 1024;     // bytes per HTTP request (8 × 512 KiB chunks)
  const PIECE_PARALLEL = 3;
  const MAX_FILE_SIZE = 50 * 1024 * 1024; // keep in sync with worker/drive/store.ts

  async function uploadFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    $('#dv-upload-tray').hidden = false;

    for (const file of files) uploadOne(file);
  }

  async function uploadOne(file) {
    if (file.size > MAX_FILE_SIZE) {
      toast(dt('tooLarge', { name: file.name, max: fmtBytes(MAX_FILE_SIZE) }), 'err');
      return;
    }
    const el = document.createElement('div');
    el.className = 'dv-up-item';
    el.innerHTML = `
      <div class="row1"><span class="nm">${escHtml(file.name)}</span><span class="st">0%</span></div>
      <div class="dv-up-bar"><i></i></div>`;
    $('#dv-upload-list').appendChild(el);
    const bar = $('.dv-up-bar i', el), st = $('.st', el), nm = $('.nm', el);

    const setPct = (p, label) => {
      bar.style.width = p + '%';
      st.textContent = label ?? (p >= 100 ? dt('finishing') : p + '%');
    };

    try {
      nm.textContent = file.name.length > 34 ? file.name.slice(0, 31) + '…' : file.name;
      const target = joinName(state.path, file.name);

      const init = await jsonReq('/upload-init', {
        path: target,
        size: file.size,
        mime: file.type || '',
      });
      const id = init.id;
      const totalPieces = Math.max(1, Math.ceil(file.size / PIECE_SIZE));
      let doneBytes = 0;
      setPct(1);

      let nextSeq = 0;
      const workers = Array.from({ length: Math.min(PIECE_PARALLEL, totalPieces) }, async () => {
        while (nextSeq < totalPieces) {
          const seq = nextSeq++;
          const start = seq * PIECE_SIZE;
          const blob = file.slice(start, Math.min(start + PIECE_SIZE, file.size));
          if (blob.size === 0) continue; // empty file: nothing to send
          await sendPieceWithRetry(id, seq, blob);
          doneBytes += blob.size;
          setPct(Math.min(99, Math.round((doneBytes / file.size) * 100)));
        }
      });
      await Promise.all(workers);
      await jsonReq('/upload-finish', { id, size: file.size });
      el.classList.add('done');
      setPct(100, dt('done'));
      setTimeout(() => el.remove(), 2500);
      if (alive && state.path === parentOf(target)) await load(state.path);
      refreshUsage();
    } catch (e) {
      el.classList.add('err');
      st.textContent = dt('failed');
      nm.title = e.message;
      if (e.message !== '401') toast(dt('uploadFailed', { msg: e.message }), 'err');
    }
  }

  async function sendPieceWithRetry(id, seq, blob) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(`/api/drive/upload-piece?id=${id}&seq=${seq}`, {
          method: 'POST',
          credentials: 'same-origin',
          body: blob,
        });
        if (!r.ok) {
          const data = await r.json().catch(() => ({}));
          throw new Error(data.error || `HTTP ${r.status}`);
        }
        return;
      } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, 600 * (attempt + 1))); }
    }
    throw lastErr;
  }

  function refreshUsage() {
    api('/usage').then((u) => {
      if (!alive) return;
      const LIMIT = 500 * 1024 ** 2; // D1 free plan: 500 MB per database
      const pct = Math.min(100, (u.bytes / LIMIT) * 100);
      $('#dv-storage-used').textContent = dt('used', { size: fmtBytes(u.bytes) });
      $('#dv-storage-files').textContent = dt('filesFolders', { files: u.files, folders: u.folders });
      $('#dv-ring-pct').textContent = pct < 0.1 ? '0%' : pct.toFixed(pct < 10 ? 1 : 0) + '%';
      requestAnimationFrame(() => {
        const fg = $('#dv-ring-fg');
        if (fg) fg.style.strokeDashoffset = String(264 * (1 - pct / 100));
      });
    }).catch(() => {});
  }

  /* ── events ──────────────────────────────────────────────────────────── */

  function bindTileEvents(container) {
    on(container, 'click', (e) => {
      const tile = e.target.closest('[data-path]');
      if (!tile) return;
      const path = tile.dataset.path;
      const item = state.items.find((i) => i.path === path);
      if (!item) return;

      if (e.target.closest('.dv-pick')) { toggleSel(path); return; }
      if (e.metaKey || e.ctrlKey) { toggleSel(path); return; }
      if (state.sel.size && !e.shiftKey) { state.sel.clear(); refreshSelection(); }
      openItem(item);
    });

    on(container, 'contextmenu', (e) => {
      const tile = e.target.closest('[data-path]');
      if (!tile) return;
      e.preventDefault();
      const path = tile.dataset.path;
      const item = state.items.find((i) => i.path === path);
      if (!state.sel.has(path)) { state.sel.clear(); state.sel.add(path); refreshSelection(); }
      const items = state.sel.size > 1
        ? state.filtered.filter((i) => state.sel.has(i.path))
        : [item];
      openCtxMenu(e.clientX, e.clientY, items);
    });
  }
  // Delegated once on the containers (the original re-bound after each render).
  bindTileEvents($('#dv-grid'));
  bindTileEvents($('#dv-list-body'));

  on(document, 'click', (e) => {
    if (!e.target.closest('#dv-ctxmenu')) hideCtxMenu();
  });

  on($('#dv-breadcrumbs'), 'click', (e) => {
    const a = e.target.closest('[data-crumb]');
    if (a) { e.preventDefault(); load(a.dataset.crumb); }
  });

  $('#dv-btn-upload').onclick = () => $('#dv-file-input').click();
  $('#dv-file-input').onchange = (e) => { uploadFiles(e.target.files); e.target.value = ''; };

  $('#dv-btn-mkdir').onclick = async () => {
    const name = await promptModal(dt('newFolder'), '', (v) =>
      validName(v) ? '' : dt('invalidFolderName'));
    if (!name) return;
    try {
      await jsonReq('/mkdir', { path: joinName(state.path, name) });
      toast(dt('folderCreated'), 'ok');
      await load(state.path);
      refreshUsage();
    } catch (e) { if (e.message !== '401') toast(e.message, 'err'); }
  };

  $('#dv-btn-view').onclick = () => {
    state.view = state.view === 'grid' ? 'list' : 'grid';
    localStorage.setItem('roost.drive.view', state.view);
    render();
  };

  $('#dv-sort').value = state.sort;
  $('#dv-sort').onchange = (e) => {
    state.sort = e.target.value;
    localStorage.setItem('roost.drive.sort', state.sort);
    render();
  };

  $('#dv-search').oninput = (e) => { state.filter = e.target.value.trim(); render(); };

  $('#dv-bulk-delete').onclick = bulkDelete;
  $('#dv-bulk-clear').onclick = () => { state.sel.clear(); refreshSelection(); };
  $('#dv-bulk-move').onclick = () => {
    const items = state.filtered.filter((i) => state.sel.has(i.path));
    if (items.length) handleAction('move', items);
  };

  $('#dv-tray-close').onclick = () => { $('#dv-upload-tray').hidden = true; };

  // keyboard
  on(document, 'keydown', (e) => {
    if (e.target.matches('input, textarea, select, [contenteditable], [contenteditable] *')) return;
    if ($('.dv-modal-back') || document.querySelector('.modal-overlay, .graph-overlay, .palette-overlay')) return;
    if (e.key === 'Escape') { state.sel.clear(); refreshSelection(); hideCtxMenu(); }
    if ((e.key === 'Backspace') && state.path !== '/') load(parentOf(state.path));
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      state.sel = new Set(state.filtered.map((i) => i.path));
      refreshSelection();
    }
    if (e.key === 'Delete' && state.sel.size) bulkDelete();
  });

  // drag & drop
  let dragDepth = 0;
  on(window, 'dragenter', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    dragDepth++;
    $('#dv-drop-overlay').hidden = false;
  });
  on(window, 'dragleave', () => {
    if (--dragDepth <= 0) { dragDepth = 0; $('#dv-drop-overlay').hidden = true; }
  });
  on(window, 'dragover', (e) => e.preventDefault());
  on(window, 'drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('#dv-drop-overlay').hidden = true;
    if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files);
  });

  /* ── boot ────────────────────────────────────────────────────────────── */

  $('#dv-dav-url').textContent = location.origin + '/dav/';
  const hash = location.hash.startsWith('#drive:') ? decodeURIComponent(location.hash.slice(7)) : '';
  load(hash.startsWith('/') ? hash : '/');
  refreshUsage();

  return () => {
    alive = false;
    stopThumbs();
    for (const fn of cleanups) fn();
  };
}
