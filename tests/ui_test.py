"""Browser test for Roost (Notetion notepad + d1-driver Drive). Run against a fresh local DB:
  npm run db:reset:local && npm run build && npx vite preview --port 4173
  pip install playwright && python -m playwright install chromium
  ROOST_URL=http://localhost:4173 ROOST_USER=... ROOST_PASSWORD=... python tests/ui_test.py
Screenshots go to $ROOST_SHOTS (default /tmp).
"""
import os, sys, json, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get('ROOST_URL', 'http://localhost:4173')
USER = os.environ['ROOST_USER']
PASS = os.environ['ROOST_PASSWORD']
SHOTS = os.environ.get('ROOST_SHOTS', '/tmp')
R = []


def ok(name, cond, info=''):
    R.append(('PASS' if cond else 'FAIL', name, str(info)[:160]))


open('/tmp/roost-up.txt', 'w').write('hello drive upload')
# 1x1 PNG
PNG = bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000'
                    '1f15c4890000000d49444154789c63f8cfc0f01f0005000201e2e6f8'
                    '660000000049454e44ae426082')
open('/tmp/roost-pic.png', 'wb').write(PNG)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1366, 'height': 820}, accept_downloads=True)
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: m.type == 'error' and not any(x in m.text for x in ['401', '409', 'Failed to load resource']) and errs.append('console: ' + m.text))
    pg.on('dialog', lambda d: d.accept())
    J = lambda js: pg.evaluate(js)
    try:
        # ── Login ─────────────────────────────────────────────
        pg.goto(BASE + '/')
        pg.wait_for_selector('.login-card', timeout=15000)
        ok('page not blank: login card renders', pg.query_selector('.login-card') is not None)
        ok('title is Roost', pg.title() == 'Roost', pg.title())
        ok('favicon is Roost svg', J("document.querySelector('link[rel=icon]').getAttribute('href')") == '/favicon.svg')
        ins = pg.query_selector_all('.login-card input')
        ok('login fields not prefilled', all(i.input_value() == '' for i in ins))
        ok('no Notetion / d1-driver branding', not any(w in pg.content() for w in ['Notetion', 'D1 Drive', 'd1-driver', 'Kite Agent']))
        ins[0].fill(USER); ins[1].fill('wrong-password')
        pg.click('.login-card button[type=submit]'); pg.wait_for_timeout(1000)
        ok('wrong password rejected', pg.query_selector('.login-card .error-box') is not None)
        ins[1].fill(PASS)
        pg.click('.login-card button[type=submit]')
        pg.wait_for_selector('.sidebar', timeout=15000)
        ok('login shows the notepad', pg.query_selector('.notelist') is not None)

        # ── Notes: create, Markdown editor, preview, autosave ─────────
        pg.click('.sidebar .new-note-btn'); pg.wait_for_selector('.cm-content', timeout=10000)
        pg.fill('.title-input', 'Roost Markdown Test')
        pg.click('.cm-content')
        md = ['# Title', '', '**bold** and *italic*', '', '- item one', '- item two', '', '```js',
              'const x = 1;', '```', '', 'Link to [[Wiki Target]]', '', '$E = mc^2$']
        # Insert as text input (bypasses CodeMirror's list/indent continuation keymaps that keyboard.type would trigger).
        pg.keyboard.insert_text('\n'.join(md) + '\n')
        pg.wait_for_timeout(600)
        cm_text = pg.inner_text('.cm-content')
        ok('editor is CodeMirror 6 (.cm-editor)', pg.query_selector('.cm-editor .cm-content[contenteditable=true]') is not None)
        ok('content kept as Markdown text in editor', '# Title' in cm_text and '**bold**' in cm_text, cm_text[:80])
        hl = J("""(() => { const spans=[...document.querySelectorAll('.cm-content .cm-line span')];
                 const h=spans.find(s=>s.textContent.includes('Title'));
                 const st=spans.find(s=>s.textContent.includes('bold'));
                 return {h: h? getComputedStyle(h).fontWeight + ' ' + h.className : null,
                         b: st? getComputedStyle(st).fontWeight + ' ' + st.className : null}; })()""")
        ok('editor shows markdown highlighting (heading/bold styled spans)', hl['h'] is not None and hl['b'] is not None, hl)
        prev = '.preview-pane'
        ok('split view: live preview visible', pg.query_selector(prev) is not None)
        ok('preview renders # Title as <h1>', J(f"!!document.querySelector('{prev} h1') && document.querySelector('{prev} h1').textContent.includes('Title')"))
        ok('preview renders **bold** as <strong>', J(f"[...document.querySelectorAll('{prev} strong')].some(e=>e.textContent==='bold')"))
        ok('preview renders list as <ul><li>', J(f"document.querySelectorAll('{prev} ul li').length>=2"))
        ok('preview renders code block with Prism', J(f"!!document.querySelector('{prev} pre code') && document.querySelector('{prev} pre').innerHTML.includes('token')"), J(f"(document.querySelector('{prev} pre')||{{}}).outerHTML"))
        ok('preview code block is a styled block (pre.code-block)', J(f"(()=>{{const p=document.querySelector('{prev} pre.code-block'); return !!p && getComputedStyle(p).display==='block' && parseFloat(getComputedStyle(p).paddingTop)>=8}})()"))
        ok('preview renders KaTeX math', J(f"!!document.querySelector('{prev} .katex')"))
        pg.wait_for_timeout(3500)  # autosave debounce
        notes = J("fetch('/api/notes').then(r=>r.json())")['notes']
        me = [n for n in notes if n['title'] == 'Roost Markdown Test']
        ok('note autosaved (title)', len(me) == 1, [n['title'] for n in notes])
        nid = me[0]['id'] if me else None
        full = J(f"fetch('/api/notes/{nid}').then(r=>r.json())")['note'] if nid else {}
        ok('note autosaved as Markdown (content)', '**bold**' in full.get('content', '') and '```js' in full.get('content', ''), full.get('content', '')[:80])

        # second edit -> new version
        pg.click('.cm-content'); pg.keyboard.press('Control+End'); pg.keyboard.type('Second edit line.')
        pg.wait_for_timeout(3500)
        full2 = J(f"fetch('/api/notes/{nid}').then(r=>r.json())")['note']
        ok('edit autosaved (version bumped)', 'Second edit line.' in full2['content'] and full2['version'] > full['version'], full2['version'])

        # attachment into the note
        pg.set_input_files('.attach-btn input[type=file]', '/tmp/roost-pic.png')
        pg.wait_for_timeout(1500)
        cm_text = pg.inner_text('.cm-content')
        ok('attachment link inserted into note', '](/api/files/' in cm_text, cm_text[-120:])
        img_ok = J(f"(async()=>{{const i=document.querySelector('{prev} img'); if(!i) return 'no img'; await new Promise(r=>setTimeout(r,800)); return i.complete && i.naturalWidth>0 ? 'loaded' : 'broken '+i.src}})()")
        ok('attachment served back and shown in preview', img_ok == 'loaded', img_ok)
        pg.wait_for_timeout(3000)

        # wiki link target note + backlinks
        r = J("fetch('/api/notes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Wiki Target',content:'target body platypus'})}).then(r=>r.json())")
        tid = r['note']['id']
        # resave the source so its [[Wiki Target]] link resolves to the new note
        pg.click('.cm-content'); pg.keyboard.press('Control+End'); pg.keyboard.type(' ')
        pg.wait_for_timeout(3500)
        pg.evaluate("window.location.reload()"); pg.wait_for_selector('.notelist', timeout=15000); pg.wait_for_timeout(800)
        pg.click('.note-list >> text=Wiki Target'); pg.wait_for_timeout(1500)
        ok('opened wiki target note', pg.input_value('.title-input') == 'Wiki Target')
        bl = pg.inner_text('.backlinks-panel') if pg.query_selector('.backlinks-panel') else ''
        ok('backlinks panel lists the linking note', 'Roost Markdown Test' in bl, bl[:100])
        # click wiki link in preview of source
        pg.click('.note-list >> text=Roost Markdown Test'); pg.wait_for_timeout(1200)
        wl = pg.query_selector(f'{prev} a.wiki-link')
        ok('wiki-link rendered in preview', wl is not None, J(f"document.querySelector('{prev}').innerHTML.slice(0,0)"))
        pg.screenshot(path=f'{SHOTS}/roost-notes.png')

        # Mermaid diagram in the seeded starter note
        pg.click('.note-list >> text=Roost Starter Guide'); pg.wait_for_timeout(2500)
        ok('preview renders Mermaid diagram (starter note)', J(f"!!document.querySelector('{prev} .mermaid-block svg')"), J(f"(document.querySelector('{prev} .mermaid-block')||{{outerHTML:'none'}}).outerHTML.slice(0,120)"))
        pg.click('.note-list >> text=Roost Markdown Test'); pg.wait_for_timeout(1500)
        pg.screenshot(path=f'{SHOTS}/roost-notes.png')

        # ── Search (command palette) ───────────────────────────
        pg.keyboard.press('Escape')
        pg.keyboard.press('Control+k'); pg.wait_for_selector('.command-input', timeout=5000)
        pg.fill('.command-input', 'platypus'); pg.wait_for_timeout(1500)
        res = pg.inner_text('.command-results')
        ok('search (FTS) finds note by body text', 'Wiki Target' in res, res[:100])
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)

        # ── Version history ───────────────────────────────────
        pg.click('button[title="Version history"], button[aria-label="Version history"], button[title="版本歷史"]')
        pg.wait_for_selector('.version-history', timeout=5000); pg.wait_for_timeout(1000)
        ok('version history opens with versions', len(pg.query_selector_all('.version-history .version-list > *')) >= 1)
        pg.click('.version-history .version-header button'); pg.wait_for_timeout(300)

        # ── Graph ─────────────────────────────────────────────
        pg.click('.sidebar-foot button[aria-label="Knowledge graph"], .sidebar-foot button[aria-label="知識圖譜"]')
        pg.wait_for_selector('.graph-view', timeout=5000); pg.wait_for_timeout(1500)
        ok('graph opens and draws nodes', J("document.querySelectorAll('.graph-view svg circle').length") >= 2, J("document.querySelectorAll('.graph-view svg circle').length"))
        pg.click('.graph-header button'); pg.wait_for_timeout(300)

        # ── Settings ──────────────────────────────────────────
        pg.click('.sidebar-foot button[aria-label="Settings"], .sidebar-foot button[aria-label="設定"]')
        pg.wait_for_selector('.settings-modal', timeout=5000)
        ok('settings panel opens', pg.query_selector('.settings-modal .settings-body') is not None)
        pg.click('.settings-modal .modal-header button'); pg.wait_for_timeout(300)

        # ── Drive ─────────────────────────────────────────────
        pg.click('.section-tabs .section-tab:nth-child(2)'); pg.wait_for_selector('.dv-app', timeout=5000); pg.wait_for_timeout(1200)
        ok('Drive tab opens the drive', pg.query_selector('.dv-sidebar #dv-btn-upload') is not None)
        ok('drive shows empty state at root', pg.is_visible('#dv-empty'))
        ok('drive shows WebDAV URL', pg.text_content('#dv-dav-url').endswith('/dav/'), pg.text_content('#dv-dav-url'))
        # make a folder
        pg.click('#dv-btn-mkdir'); pg.wait_for_selector('.dv-modal input')
        pg.fill('.dv-modal input', 'Docs'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1200)
        ok('drive: new folder appears', pg.query_selector('.dv-tile[data-path="/Docs"]') is not None)
        # open it and upload
        pg.click('.dv-tile[data-path="/Docs"]'); pg.wait_for_timeout(1000)
        ok('drive: folder opens (breadcrumb)', 'Docs' in pg.inner_text('#dv-breadcrumbs'))
        pg.set_input_files('#dv-file-input', ['/tmp/roost-up.txt', '/tmp/roost-pic.png']); pg.wait_for_timeout(2500)
        ok('drive: upload lists files', pg.query_selector('.dv-tile[data-path="/Docs/roost-up.txt"]') is not None and pg.query_selector('.dv-tile[data-path="/Docs/roost-pic.png"]') is not None)
        ok('drive: usage ring updated', 'files' in pg.inner_text('#dv-storage-files') or '檔案' in pg.inner_text('#dv-storage-files'), pg.inner_text('#dv-storage-files'))
        # list view toggle + back to grid
        pg.click('#dv-btn-view'); pg.wait_for_timeout(300)
        ok('drive: list view', pg.is_visible('#dv-list-wrap') and len(pg.query_selector_all('tr.dv-row')) == 2)
        pg.click('#dv-btn-view'); pg.wait_for_timeout(300)
        # preview text file
        pg.click('.dv-tile[data-path="/Docs/roost-up.txt"]'); pg.wait_for_selector('.dv-modal pre')
        ok('drive: preview text file', 'hello drive upload' in pg.inner_text('.dv-modal pre'))
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        pg.screenshot(path=f'{SHOTS}/roost-drive.png')
        # download via context menu
        pg.click('.dv-tile[data-path="/Docs/roost-up.txt"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        with pg.expect_download() as dl:
            pg.click('#dv-ctxmenu button[data-act=download]')
        ok('drive: download content', open(dl.value.path()).read() == 'hello drive upload')
        # rename
        pg.click('.dv-tile[data-path="/Docs/roost-up.txt"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        pg.click('#dv-ctxmenu button[data-act=rename]'); pg.wait_for_selector('.dv-modal input')
        pg.fill('.dv-modal input', 'renamed.txt'); pg.click('.dv-modal .actions .btn.primary'); pg.wait_for_timeout(1200)
        ok('drive: rename', pg.query_selector('.dv-tile[data-path="/Docs/renamed.txt"]') is not None and pg.query_selector('.dv-tile[data-path="/Docs/roost-up.txt"]') is None)
        # move to root via folder picker
        pg.click('.dv-tile[data-path="/Docs/renamed.txt"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        pg.click('#dv-ctxmenu button[data-act=move]'); pg.wait_for_selector('.dv-folder-pick label')
        pg.click('.dv-folder-pick label[data-f="/"]'); pg.click('.dv-modal .actions .btn.primary'); pg.wait_for_timeout(1200)
        ok('drive: move to root', pg.query_selector('.dv-tile[data-path="/Docs/renamed.txt"]') is None)
        # select + bulk delete
        pg.hover('.dv-tile[data-path="/Docs/roost-pic.png"]'); pg.click('.dv-tile[data-path="/Docs/roost-pic.png"] .dv-pick')
        ok('drive: bulk bar on selection', pg.is_visible('#dv-bulkbar'))
        pg.click('#dv-bulk-delete'); pg.wait_for_selector('.dv-modal'); pg.click('.dv-modal .actions .btn.danger'); pg.wait_for_timeout(1200)
        ok('drive: delete', pg.query_selector('.dv-tile[data-path="/Docs/roost-pic.png"]') is None)
        pg.click('#dv-breadcrumbs a[data-crumb="/"]'); pg.wait_for_timeout(1000)
        ok('drive: breadcrumb home shows moved file', pg.query_selector('.dv-tile[data-path="/renamed.txt"]') is not None)
        # WebDAV sees the same files
        dav = J("fetch('/dav/',{method:'PROPFIND',headers:{Depth:'1'}}).then(r=>r.status)")
        ok('webdav from browser without Basic auth -> 401', dav == 401, dav)
        # back to notes
        pg.click('.section-tabs .section-tab:nth-child(1)'); pg.wait_for_selector('.notelist', timeout=5000)
        ok('Notes tab returns to the notepad', pg.query_selector('.cm-content') is not None or pg.query_selector('.editor-pane') is not None)
        pg.reload(); pg.wait_for_selector('.sidebar', timeout=15000)
        ok('session survives reload', pg.query_selector('.login-card') is None)
        ok('no page errors', not errs, errs[:5])
    except Exception as e:
        ok('test crashed', False, repr(e))
        try:
            pg.screenshot(path=f'{SHOTS}/roost-crash.png')
        except Exception:
            pass
    b.close()

for r in R:
    print('%s  %s  %s' % r)
fails = [r for r in R if r[0] == 'FAIL']
print(f'\n{len(R) - len(fails)} passed, {len(fails)} failed')
sys.exit(1 if fails else 0)
