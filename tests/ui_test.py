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

# Media for the thumbnail / preview tests (ffmpeg when available; the video part is skipped otherwise).
import shutil, subprocess
HAVE_FFMPEG = shutil.which('ffmpeg') is not None
MEDIA = []
if HAVE_FFMPEG:
    ff = lambda *a: subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *a], check=True)
    ff('-f', 'lavfi', '-i', 'testsrc=size=640x400:rate=1', '-frames:v', '1', '/tmp/roost-photo.png')
    ff('-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '2', '-c:v', 'libvpx', '-b:v', '300k', '/tmp/roost-clip.webm')
    ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libvorbis', '/tmp/roost-tone.ogg')
    MEDIA = ['/tmp/roost-photo.png', '/tmp/roost-clip.webm', '/tmp/roost-tone.ogg']
else:
    import struct, zlib
    def png(w, h):
        raw = b''.join(b'\x00' + b''.join(bytes((x * 255 // w, y * 255 // h, 160)) for x in range(w)) for y in range(h))
        chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
    open('/tmp/roost-photo.png', 'wb').write(png(160, 100))
    MEDIA = ['/tmp/roost-photo.png']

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

        # attachment into the note → a real Drive file in the one /Attachments folder
        ATT = '/Attachments'
        ATT_URL = '/api/drive/file/Attachments'
        pg.set_input_files('.attach-btn input[type=file]', '/tmp/roost-pic.png')
        pg.wait_for_timeout(1500)
        cm_text = pg.inner_text('.cm-content')
        ok('attachment inserted as Drive image link', f'![roost-pic.png]({ATT_URL}/roost-pic.png)' in cm_text, cm_text[-160:])
        img_ok = J(f"(async()=>{{const i=document.querySelector('{prev} img'); if(!i) return 'no img'; await new Promise(r=>setTimeout(r,800)); return i.complete && i.naturalWidth>0 ? 'loaded' : 'broken '+i.src}})()")
        ok('attachment served from the Drive URL and shown in preview', img_ok == 'loaded', img_ok)
        lst = J(f"fetch('/api/drive/list?path='+encodeURIComponent('{ATT}')).then(r=>r.json())")
        ok('attachment is a Drive node in /Attachments (no subfolder)', 'roost-pic.png' in [i['name'] for i in lst.get('items', [])] and all(i['type'] == 'file' for i in lst.get('items', [])), lst)
        # same name again → file-manager style suffix
        pg.set_input_files('.attach-btn input[type=file]', '/tmp/roost-pic.png')
        pg.wait_for_timeout(1500)
        ok('name collision gets " (2)"', f'{ATT_URL}/roost-pic%20%282%29.png' in pg.inner_text('.cm-content'), pg.inner_text('.cm-content')[-160:])
        # paste a file into the editor
        pasted = J("""(async()=>{ const dt=new DataTransfer(); dt.items.add(new File(['pasted text'],'pasted.txt',{type:'text/plain'}));
                     const ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});
                     document.querySelector('.cm-content').dispatchEvent(ev); await new Promise(r=>setTimeout(r,1500));
                     return document.querySelector('.cm-content').innerText; })()""")
        ok('paste a file into the editor uploads it to the Drive', f'[pasted.txt]({ATT_URL}/pasted.txt)' in pasted, pasted[-160:])
        # drop a file onto the editor
        dropped = J("""(async()=>{ const dt=new DataTransfer(); dt.items.add(new File(['dropped'],'dropped.md',{type:'text/markdown'}));
                      const r=document.querySelector('.cm-content').getBoundingClientRect();
                      const ev=new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:r.left+20,clientY:r.top+10});
                      document.querySelector('.cm-content').dispatchEvent(ev); await new Promise(r=>setTimeout(r,1500));
                      return document.querySelector('.cm-content').innerText; })()""")
        ok('drop a file onto the editor uploads it to the Drive', f'[dropped.md]({ATT_URL}/dropped.md)' in dropped, dropped[:200])
        ok('a drop never splits the line it lands on', dropped.startswith('# Title\n') or dropped.startswith('# Title\n\n'), dropped[:60])
        # insert a link to an existing Drive file with the picker
        J("""(async()=>{const f=new FormData(); f.append('file', new File(['%PDF-1.4'],'manual.pdf',{type:'application/pdf'}));
              await fetch('/api/drive/mkdir',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:'/Library'})});
              const i=await (await fetch('/api/drive/upload-init',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:'/Library/manual.pdf',size:8,mime:'application/pdf'})})).json();
              await fetch('/api/drive/upload-piece?id='+i.id+'&seq=0',{method:'POST',body:new TextEncoder().encode('%PDF-1.4')});
              await fetch('/api/drive/upload-finish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:i.id,size:8})}); })()""")
        pg.click('.cm-content'); pg.keyboard.press('Control+End')
        pg.click('.insert-drive-btn'); pg.wait_for_selector('.drive-picker .drive-picker-row', timeout=5000)
        ok('drive picker lists Drive root folders', pg.query_selector('.drive-picker-row[data-path="/Attachments"]') is not None and pg.query_selector('.drive-picker-row[data-path="/Library"]') is not None)
        pg.click('.drive-picker-row[data-path="/Library"]'); pg.wait_for_selector('.drive-picker-row[data-path="/Library/manual.pdf"]', timeout=5000)
        pg.click('.drive-picker-row[data-path="/Library/manual.pdf"]'); pg.wait_for_timeout(500)
        ok('picker closes after choosing', pg.query_selector('.drive-picker') is None)
        ok('insert from Drive adds a Markdown link', '[manual.pdf](/api/drive/file/Library/manual.pdf)' in pg.inner_text('.cm-content'), pg.inner_text('.cm-content')[-160:])
        # picker inserts images with image syntax
        pg.click('.insert-drive-btn'); pg.wait_for_selector('.drive-picker', timeout=5000)
        pg.click('.drive-picker .crumb[data-crumb="/"]'); pg.wait_for_selector('.drive-picker-row[data-path="/Attachments"]', timeout=5000)
        pg.click('.drive-picker-row[data-path="/Attachments"]'); pg.wait_for_selector(f'.drive-picker-row[data-path="{ATT}/roost-pic.png"]', timeout=5000)
        try:
            pg.wait_for_selector(f'.drive-picker-row[data-path="{ATT}/roost-pic.png"] .drive-picker-thumb.has-thumb img.thumb-img', timeout=6000)
        except Exception:
            pass
        ok('drive picker: image rows show a thumbnail', J(f"(()=>{{const i=document.querySelector('.drive-picker-row[data-path=\"{ATT}/roost-pic.png\"] img.thumb-img');return !!i&&i.complete&&i.naturalWidth>0}})()"))
        pg.click(f'.drive-picker-row[data-path="{ATT}/roost-pic.png"]'); pg.wait_for_timeout(800)
        n_img = J(f"[...document.querySelectorAll('{prev} img')].filter(i=>i.complete&&i.naturalWidth>0).length")
        ok('insert from Drive embeds an image (renders in preview)', n_img >= 3, n_img)
        pg.wait_for_timeout(3500)
        saved = J(f"fetch('/api/notes/{nid}').then(r=>r.json())")['note']['content']
        ok('attachment links autosaved in the note', f'{ATT_URL}/roost-pic.png' in saved and '/api/drive/file/Library/manual.pdf' in saved)
        ok('no legacy /api/files/<id> links', '/api/files/' not in saved)
        legacy = J("fetch('/api/files/abc').then(r=>r.status)")
        ok('legacy GET /api/files/:id removed', legacy == 404, legacy)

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
        ok('drive root shows the Attachments folder', pg.query_selector('.dv-tile[data-path="/Attachments"]') is not None)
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

        # ── Media thumbnails + preview ────────────────────────
        pg.click('#dv-btn-mkdir'); pg.wait_for_selector('.dv-modal input')
        pg.fill('.dv-modal input', 'Media'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1000)
        pg.click('.dv-tile[data-path="/Media"]'); pg.wait_for_timeout(800)
        pg.set_input_files('#dv-file-input', MEDIA + ['/tmp/roost-pic.png']); pg.wait_for_timeout(3000)
        pg.wait_for_selector('.dv-tile[data-path="/Media/roost-photo.png"] .dv-ftile.has-thumb img.thumb-img', timeout=10000)
        thumb = J("(()=>{const i=document.querySelector('.dv-tile[data-path=\"/Media/roost-photo.png\"] img.thumb-img');const r=i.getBoundingClientRect();return {ok:i.complete&&i.naturalWidth>0,w:r.width,h:r.height,fit:getComputedStyle(i).objectFit,src:i.src.slice(0,5)}})()")
        ok('drive grid: png tile shows a real <img> thumbnail filling the icon area', thumb['ok'] and thumb['w'] > 80 and thumb['h'] > 60 and thumb['fit'] == 'cover', thumb)
        ok('drive grid: 1x1 png also gets a thumbnail', J("!!document.querySelector('.dv-tile[data-path=\"/Media/roost-pic.png\"] .dv-ftile.has-thumb img.thumb-img')"))
        if HAVE_FFMPEG:
            try:
                pg.wait_for_selector('.dv-tile[data-path="/Media/roost-clip.webm"] .dv-ftile.has-thumb img.thumb-img', timeout=15000)
            except Exception:
                pass
            vt = J("(()=>{const t=document.querySelector('.dv-tile[data-path=\"/Media/roost-clip.webm\"] .dv-ftile');const i=t&&t.querySelector('img.thumb-img');return {thumb:!!i&&i.complete&&i.naturalWidth>0,badge:!!t&&!!t.querySelector('.dv-play-badge')&&getComputedStyle(t.querySelector('.dv-play-badge')).opacity==='1'}})()")
            ok('drive grid: webm tile shows a first-frame thumbnail with a play badge', vt['thumb'] and vt['badge'], vt)
            ok('drive grid: audio tile shows the audio icon', J("!!document.querySelector('.dv-tile[data-path=\"/Media/roost-tone.ogg\"] .dv-ftile.g-audio svg') && !document.querySelector('.dv-tile[data-path=\"/Media/roost-tone.ogg\"] img')"))
        else:
            ok('SKIP video thumbnail (ffmpeg not installed)', True)
        pg.mouse.move(700, 700); pg.wait_for_timeout(500)
        pg.screenshot(path=f'{SHOTS}/roost-thumbs.png')
        # list view: small thumbnails beside the names
        pg.click('#dv-btn-view'); pg.wait_for_timeout(1500)
        ok('drive list: image row has a small thumbnail', J("(()=>{const i=document.querySelector('tr.dv-row[data-path=\"/Media/roost-photo.png\"] img.thumb-img');return !!i&&i.naturalWidth>0&&i.getBoundingClientRect().width<=48})()"))
        if HAVE_FFMPEG:
            ok('drive list: video row has a small thumbnail', J("!!document.querySelector('tr.dv-row[data-path=\"/Media/roost-clip.webm\"] img.thumb-img')"))
        pg.click('#dv-btn-view'); pg.wait_for_timeout(800)
        # preview: image full-size with prev/next through the folder's media
        pg.click('.dv-tile[data-path="/Media/roost-photo.png"]'); pg.wait_for_selector('.dv-modal-preview img.dv-preview-img', timeout=5000); pg.wait_for_timeout(800)
        pv = J("(()=>{const i=document.querySelector('.dv-modal-preview img.dv-preview-img');return {ok:i.complete&&i.naturalWidth===640,w:i.getBoundingClientRect().width}})()")
        ok('preview: image opens (zoom-to-fit)', pv['ok'] and pv['w'] > 300, pv)
        ok('preview: prev/next arrows for folder media', pg.query_selector('.dv-modal-preview .dv-nav.next') is not None)
        if HAVE_FFMPEG:
            # sorted by name: roost-clip.webm, roost-photo.png, roost-pic.png, roost-tone.ogg → ArrowLeft from photo = clip
            pg.keyboard.press('ArrowLeft'); pg.wait_for_selector('.dv-modal-preview video', timeout=5000)
            try:
                pg.wait_for_function("(()=>{const v=document.querySelector('.dv-modal-preview video');return v&&v.readyState>0})()", timeout=10000)
            except Exception:
                pass
            vs = J("(()=>{const v=document.querySelector('.dv-modal-preview video');return {rs:v.readyState,controls:v.controls,dur:v.duration}})()")
            ok('preview: video plays with native controls (readyState > 0)', vs['rs'] > 0 and vs['controls'], vs)
            seek = J("new Promise(r=>{const v=document.querySelector('.dv-modal-preview video');v.pause();v.onseeked=()=>r(v.currentTime);v.currentTime=1.5;setTimeout(()=>r(-1),8000)})")
            ok('preview: video can seek (Range requests)', seek > 1.0, seek)
            pg.keyboard.press('ArrowLeft'); pg.wait_for_selector('.dv-modal-preview audio', timeout=5000)
            au = J("(()=>{const a=document.querySelector('.dv-modal-preview audio');return {controls:a.controls,src:a.getAttribute('src')}})()")
            ok('preview: audio has controls (arrow keys wrap around the folder media)', au['controls'] and 'roost-tone.ogg' in au['src'], au)
            pg.click('.dv-modal-preview .dv-nav.next'); pg.wait_for_selector('.dv-modal-preview video', timeout=5000)
            ok('preview: next arrow button navigates', pg.query_selector('.dv-modal-preview video') is not None)
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        # thumbnails are cached: going back into the folder does not re-download them
        pg.click('#dv-breadcrumbs a[data-crumb="/"]'); pg.wait_for_timeout(800)
        reqs = []
        pg.on('request', lambda r: '/api/drive/file/Media/' in r.url and reqs.append(r.url))
        pg.click('.dv-tile[data-path="/Media"]'); pg.wait_for_timeout(1500)
        ok('thumbnails cached in memory across navigation', not reqs and J("!!document.querySelector('.dv-tile[data-path=\"/Media/roost-photo.png\"] .dv-ftile.has-thumb')"), reqs)
        pg.click('#dv-breadcrumbs a[data-crumb="/"]'); pg.wait_for_timeout(800)

        # WebDAV sees the same files
        dav = J("fetch('/dav/',{method:'PROPFIND',headers:{Depth:'1'}}).then(r=>r.status)")
        ok('webdav from browser without Basic auth -> 401', dav == 401, dav)

        # ── Attachments in the Drive ──────────────────────────
        pg.click('.dv-tile[data-path="/Attachments"]'); pg.wait_for_timeout(1000)
        ok('drive: /Attachments has no per-note subfolders', J("[...document.querySelectorAll('#dv-grid .dv-tile')].every(t=>t.dataset.path.split('/').length===3)"))
        names = J("[...document.querySelectorAll('#dv-grid .dv-tile')].map(t=>t.dataset.path.split('/').pop())")
        ok('drive: note attachments listed', set(['roost-pic.png', 'roost-pic (2).png', 'pasted.txt', 'dropped.md']) <= set(names), names)
        pg.screenshot(path=f'{SHOTS}/roost-attachments.png')
        # WebDAV PROPFIND lists them
        import base64, urllib.request
        req = urllib.request.Request(BASE + '/dav/Attachments/', method='PROPFIND', headers={
            'Depth': '1', 'Authorization': 'Basic ' + base64.b64encode(f'{USER}:{PASS}'.encode()).decode()})
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req) as resp:  # bypass any HTTP(S)_PROXY
            body = resp.read().decode()
            ok('webdav PROPFIND lists the note attachments', resp.status == 207 and 'roost-pic.png' in body and 'pasted.txt' in body, resp.status)
        # Insert into current note (Drive context menu)
        pg.click(f'.dv-tile[data-path="{ATT}/pasted.txt"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        ok('drive: context menu offers "Insert into current note"', pg.query_selector('#dv-ctxmenu button[data-act=insertnote]') is not None)
        pg.click('#dv-ctxmenu button[data-act=insertnote]'); pg.wait_for_timeout(1500)
        c1 = J(f"fetch('/api/notes/{nid}').then(r=>r.json())")['note']['content']
        ok('drive: insert into current note appends the link', c1.count(f'{ATT_URL}/pasted.txt') == 2, c1[-120:])
        # rename an attachment in the Drive → the note's link follows
        pg.click(f'.dv-tile[data-path="{ATT}/dropped.md"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        pg.click('#dv-ctxmenu button[data-act=rename]'); pg.wait_for_selector('.dv-modal input')
        pg.fill('.dv-modal input', 'dropped renamed.md'); pg.click('.dv-modal .actions .btn.primary'); pg.wait_for_timeout(1500)
        c2 = J(f"fetch('/api/notes/{nid}').then(r=>r.json())")['note']['content']
        ok('drive: renaming an attachment rewrites the note link', f'{ATT_URL}/dropped%20renamed.md' in c2 and f'{ATT_URL}/dropped.md' not in c2, c2[:200])
        # delete an attachment from the Drive
        pg.click(f'.dv-tile[data-path="{ATT}/roost-pic (2).png"]', button='right'); pg.wait_for_selector('#dv-ctxmenu:not([hidden])')
        pg.click('#dv-ctxmenu button[data-act=delete]'); pg.wait_for_selector('.dv-modal'); pg.click('.dv-modal .actions .btn.danger'); pg.wait_for_timeout(1200)
        ok('drive: attachment can be deleted', pg.query_selector(f'.dv-tile[data-path="{ATT}/roost-pic (2).png"]') is None)
        st = J(f"fetch('{ATT_URL}/roost-pic%20%282%29.png').then(r=>r.status)")
        ok('deleted attachment is gone (404)', st == 404, st)

        # ── Shared note keeps its Drive images ────────────────
        sh = J(f"fetch('/api/shares',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{note_id:'{nid}'}})}}).then(r=>r.json())")['share']
        sp = ctx.browser.new_context().new_page()  # no session cookie
        sp.goto(f"{BASE}/s/{sh['slug']}"); sp.wait_for_timeout(1500)
        simg = sp.evaluate("[...document.querySelectorAll('.content img')].map(i=>({src:i.getAttribute('src'),ok:i.complete&&i.naturalWidth>0}))")
        ok('share page rewrites Drive images to /s/<slug>/file/', bool(simg) and all(i['src'].startswith(f"/s/{sh['slug']}/file/") for i in simg), simg)
        live = [i for i in simg if '%282%29' not in i['src']]  # "roost-pic (2).png" was deleted from the Drive above
        ok('share page images load without a session', bool(live) and all(i['ok'] for i in live), simg)
        other = sp.evaluate(f"fetch('/s/{sh['slug']}/file/Docs/roost-up.txt').then(r=>r.status)")
        ok('share file route refuses files the note does not link', other == 404, other)
        nosess = sp.evaluate(f"fetch('{ATT_URL}/roost-pic.png').then(r=>r.status)")
        ok('private Drive URL needs the session', nosess == 401, nosess)
        # passphrase share: images load after unlocking
        J(f"fetch('/api/shares',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{note_id:'{nid}',passphrase:'opensesame'}})}})")
        sh2 = [x for x in J("fetch('/api/shares').then(r=>r.json())")['shares'] if x['note_id'] == nid][0]
        locked = sp.evaluate(f"fetch('/s/{sh2['slug']}/file/Attachments/roost-pic.png').then(r=>r.status)")
        ok('passphrase share: files locked before unlocking', locked == 401, locked)
        sp.goto(f"{BASE}/s/{sh2['slug']}"); sp.fill('input[name=passphrase]', 'opensesame'); sp.click('button[type=submit]'); sp.wait_for_timeout(1500)
        simg2 = sp.evaluate("[...document.querySelectorAll('.content img')].filter(i=>!i.src.includes('%282%29')).map(i=>i.complete&&i.naturalWidth>0)")
        ok('passphrase share: images load after unlocking', bool(simg2) and all(simg2), simg2)
        sp.screenshot(path=f'{SHOTS}/roost-share.png')
        sp.context.close()

        # deleting the note leaves its Drive files alone
        tmp = J("fetch('/api/notes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Throwaway'})}).then(r=>r.json())")['note']['id']
        J(f"(async()=>{{const f=new FormData(); f.append('file', new File(['x'],'keep.txt',{{type:'text/plain'}})); f.append('note_id','{tmp}'); return (await fetch('/api/files',{{method:'POST',body:f}})).status}})()")
        J(f"fetch('/api/notes/{tmp}',{{method:'DELETE'}})"); J(f"fetch('/api/notes/{tmp}?permanent=1',{{method:'DELETE'}})")
        kept = J("fetch('/api/drive/list?path=/Attachments').then(r=>r.json())")
        ok('deleting a note keeps its Drive files', 'keep.txt' in [i['name'] for i in kept.get('items', [])], kept)
        pg.click('#dv-breadcrumbs a[data-crumb="/"]'); pg.wait_for_timeout(800)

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
