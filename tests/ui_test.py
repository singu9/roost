"""Browser test for Roost. Run against a fresh local DB:
  npm run db:reset:local && npm run dev   (or: npm run build && npx vite preview)
  pip install playwright && python -m playwright install chromium
  python tests/ui_test.py
"""
import os, sys
from playwright.sync_api import sync_playwright
BASE = os.environ.get('ROOST_URL', 'http://localhost:5173')
USER = os.environ.get('ROOST_USER', 'admin')
PASS = os.environ.get('ROOST_PASSWORD', 'notetion-local-dev')
import json, time
open('/tmp/up.txt','w').write('hello upload')
R=[]
def ok(name, cond, info=''):
    R.append(('PASS' if cond else 'FAIL', name, str(info)[:120])); 
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1280,'height':800}, accept_downloads=True); pg=ctx.new_page()
    errs=[]
    pg.on('pageerror', lambda e: errs.append('pageerror: '+str(e)))
    pg.on('console', lambda m: m.type=='error' and not any(x in m.text for x in ['407','401']) and errs.append('console: '+m.text))
    prompts=[]
    def dlg(d):
        if d.type=='prompt': d.accept(prompts.pop(0) if prompts else 'x')
        elif d.type=='confirm': d.accept()
        else: (d.message!='Invalid credentials' and errs.append('alert: '+d.message)); d.accept()
    pg.on('dialog', dlg)
    T=lambda sel='.content-area': pg.inner_text(sel)
    try:
        pg.goto(BASE + '/'); pg.wait_for_timeout(1500)
        ok('page renders login', pg.query_selector('.login-card') is not None)
        ok('title is Roost', pg.title()=='Roost', pg.title())
        ins=pg.query_selector_all('.login-card input'); ins[0].fill(USER); ins[1].fill('wrong')
        pg.click('button[type=submit]'); pg.wait_for_timeout(1200)
        ok('wrong password rejected', pg.query_selector('.login-card') is not None)
        ins=pg.query_selector_all('.login-card input'); ins[1].fill(PASS)
        pg.click('button[type=submit]'); pg.wait_for_timeout(2000)
        ok('login shows app', pg.query_selector('.app-header') is not None)
        # DRIVE
        prompts.append('Docs'); pg.click('text=New Folder'); pg.wait_for_timeout(500)
        m=pg.query_selector('.modal input')
        if m: m.fill('Docs'); pg.keyboard.press('Enter')
        pg.wait_for_timeout(1500)
        ok('new folder shows as folder', '📁' in T() and 'Docs' in T(), T()[:100])
        pg.dblclick('text=Docs'); pg.wait_for_timeout(1500)
        ok('open folder', 'empty' in T().lower(), T()[:80])
        pg.query_selector('input[type=file]').set_input_files('/tmp/up.txt'); pg.wait_for_timeout(2500)
        ok('upload into folder', 'up.txt' in T(), T()[:100])
        r=pg.evaluate("fetch('/api/files?path=/Docs').then(r=>r.json())")
        ok('file stored at /Docs/up.txt', any(i['path']=='/Docs/up.txt' and i['size']==12 for i in r['items']), r)
        with pg.expect_download() as dl:
            pg.click('.file-item >> text=⬇️') if pg.query_selector('.file-item >> text=⬇️') else pg.click('text=⬇️')
        path=dl.value.path(); ok('download content', open(path).read()=='hello upload')
        pg.click('.file-item >> text=up.txt', button='right'); pg.wait_for_timeout(500)
        ok('right-click menu', 'Rename' in pg.inner_text('body'), '')
        pg.keyboard.press('Escape'); pg.mouse.click(5,790); pg.wait_for_timeout(300)
        pg.evaluate("window.dispatchEvent(new CustomEvent('navigate-drive',{detail:{path:'/'}}))")
        pg.wait_for_timeout(1200)
        # sidebar shows folder
        ok('drive sidebar lists folder', 'Docs' in T('.sidebar'), T('.sidebar')[:100])
        # API rename/move/delete via UI endpoints
        r=pg.evaluate("fetch('/api/files/move',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({from:'/Docs',to:'/Archive'})}).then(r=>r.status)")
        r2=pg.evaluate("fetch('/api/files?path=/Archive').then(r=>r.json())")
        ok('move folder keeps contents', r==200 and any(i['path']=='/Archive/up.txt' for i in r2.get('items',[])), (r,r2))
        pg.reload(); pg.wait_for_timeout(2000)
        ok('session survives reload', pg.query_selector('.app-header') is not None)
        ok('drive shows moved folder', 'Archive' in T() and 'Docs' not in T(), T()[:100])
        # NOTES
        pg.click('role=tab[name=/Notes/]'); pg.wait_for_timeout(1200)
        pg.click('button:has-text("+ New Note") >> nth=0'); pg.wait_for_timeout(500)
        pg.fill('.modal input','Hello Roost'); pg.click('.modal >> text=Create'); pg.wait_for_timeout(2000)
        ed=pg.query_selector('.cm-content'); ok('editor opens', ed is not None)
        if ed:
            ed.click(); pg.keyboard.type('quokka content here'); pg.wait_for_timeout(4000)
        pg.reload(); pg.wait_for_timeout(2000); pg.click('role=tab[name=/Notes/]'); pg.wait_for_timeout(1500)
        ok('note listed after reload', 'Hello Roost' in T(), T()[:120])
        notes=pg.evaluate("fetch('/api/notes').then(r=>r.json())")
        nl=notes.get('notes', notes) if isinstance(notes,dict) else notes
        ok('note content autosaved', any('quokka' in (n.get('content') or '') for n in nl), [ (n.get('title'),(n.get('content') or '')[:30]) for n in nl])
        # notes folder
        prompts.append('Journal'); pg.click('.sidebar button[title="New folder"]'); pg.wait_for_timeout(1500)
        ok('notes folder created', 'Journal' in T('.sidebar'), T('.sidebar')[:100])
        # SEARCH
        pg.click('role=tab[name=/Search/]'); pg.wait_for_timeout(600)
        si=pg.query_selector('.sidebar input'); 
        if si: si.fill('quokka'); pg.wait_for_timeout(2000)
        ok('search finds note', 'Hello Roost' in pg.inner_text('body'), pg.inner_text('.sidebar')[:100])
        pg.click('.sidebar >> text=Hello Roost'); pg.wait_for_timeout(2000)
        ok('search result opens note', 'quokka' in (pg.inner_text('.cm-content') if pg.query_selector('.cm-content') else ''), '')
        # edit again to check consecutive saves
        pg.click('.cm-content'); pg.keyboard.press('End'); pg.keyboard.type(' more'); pg.wait_for_timeout(2500)
        pg.keyboard.type(' again'); pg.wait_for_timeout(2500)
        nn=pg.evaluate("fetch('/api/notes').then(r=>r.json())")['notes']
        ok('repeated autosaves', any((n.get('content') or '').endswith('more again') for n in nn), [(n.get('content') or '')[-30:] for n in nn])
        # separation: drive folder not in notes, notes folder not in drive
        d=pg.evaluate("fetch('/api/files/dirs').then(r=>r.json())"); f=pg.evaluate("fetch('/api/folders?flat=true').then(r=>r.json())")
        ok('drive and notes folders separate', '/Journal' not in d['folders'] and all(x['path']!='/Archive' for x in f['folders']), (d,[x['path'] for x in f['folders']]))
        # logout
        pg.click('button[aria-label="Logout"]'); pg.wait_for_timeout(1200)
        ok('logout returns to login', pg.query_selector('.login-card') is not None)
        pg.reload(); pg.wait_for_timeout(1500)
        ok('stays logged out after reload', pg.query_selector('.login-card') is not None)
        pg.screenshot(path='/tmp/final.png')
    except Exception as e:
        ok('SCRIPT', False, repr(e)[:200]); pg.screenshot(path='/tmp/fail.png')
    ok('no JS errors', not errs, errs)
    b.close()
for r in R: print('%-5s %-36s %s'%r)

sys.exit(0 if all(r[0]=='PASS' for r in R) else 1)
