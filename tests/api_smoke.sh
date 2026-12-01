#!/usr/bin/env bash
# API + WebDAV smoke test against a running Roost (npm run build && npx vite preview).
#   ROOST_URL=http://localhost:4173 ROOST_USER=... ROOST_PASSWORD=... bash tests/api_smoke.sh
set -u
B=${ROOST_URL:-http://localhost:4173}
U=${ROOST_USER:?set ROOST_USER}
P=${ROOST_PASSWORD:?set ROOST_PASSWORD}
CJ=$(mktemp)
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
J='content-type: application/json'

check "health" "$(code $B/api/health)" 200
check "login wrong password -> 401" "$(code -XPOST $B/api/auth/login -H "$J" -d "{\"username\":\"$U\",\"password\":\"nope\"}")" 401
check "login ok -> 200" "$(code -c $CJ -XPOST $B/api/auth/login -H "$J" -d "{\"username\":\"$U\",\"password\":\"$P\"}")" 200
check "me with session" "$(code -b $CJ $B/api/auth/me)" 200
check "notes without session -> 401" "$(code $B/api/notes)" 401

# Notes, wiki-links, backlinks, search, versions
A=$(curl -s -b $CJ -XPOST $B/api/notes -H "$J" -d '{"title":"Smoke Alpha","content":"# Alpha\nsee [[Smoke Beta]] #smoketag"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["note"]["id"])')
Bn=$(curl -s -b $CJ -XPOST $B/api/notes -H "$J" -d '{"title":"Smoke Beta","content":"beta body wombat"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["note"]["id"])')
check "create notes" "$([ -n "$A" ] && [ -n "$Bn" ] && echo ok)" ok
V=$(curl -s -b $CJ $B/api/notes/$A | python3 -c 'import sys,json;print(json.load(sys.stdin)["note"]["version"])')
check "edit note (PATCH)" "$(code -b $CJ -XPATCH $B/api/notes/$A -H "$J" -d "{\"content\":\"# Alpha v2\\nsee [[Smoke Beta]] #smoketag\",\"base_version\":$V}")" 200
check "stale edit -> 409" "$(code -b $CJ -XPATCH $B/api/notes/$A -H "$J" -d "{\"content\":\"x\",\"base_version\":$V}")" 409
BL=$(curl -s -b $CJ $B/api/notes/$Bn/backlinks)
check "backlinks of Beta include Alpha" "$(echo "$BL" | grep -q "$A" && echo yes)" yes
S=$(curl -s -b $CJ "$B/api/search?q=wombat")
check "FTS search finds Beta" "$(echo "$S" | grep -q "$Bn" && echo yes)" yes
VS=$(curl -s -b $CJ $B/api/notes/$A/versions)
check "version history has a snapshot" "$(echo "$VS" | python3 -c 'import sys,json;d=json.load(sys.stdin);print("yes" if len(d.get("versions",[]))>=1 else d)')" yes
G=$(curl -s -b $CJ $B/api/graph)
check "graph has the wiki edge" "$(echo "$G" | python3 -c "import sys,json;d=json.load(sys.stdin);print('yes' if any(e['source']=='$A' and e['target']=='$Bn' for e in d['edges']) else d)")" yes
check "tags list has smoketag" "$(curl -s -b $CJ $B/api/tags | grep -q smoketag && echo yes)" yes
check "settings PUT" "$(code -b $CJ -XPUT $B/api/settings -H "$J" -d '{"accent":"teal"}')" 200

# Attachments are Drive files (/Attachments/<note title>/<name>, stored chunked in roost-files)
head -c 1200000 /dev/urandom > /tmp/att.bin
ATT=$(curl -s -b $CJ -F "file=@/tmp/att.bin;type=application/octet-stream" -F "note_id=$A" $B/api/files)
AURL=$(echo "$ATT" | python3 -c 'import sys,json;print(json.load(sys.stdin)["file"]["url"])')
APATH=$(echo "$ATT" | python3 -c 'import sys,json;print(json.load(sys.stdin)["file"]["path"])')
check "attachment saved under /Attachments/" "$(case "$APATH" in /Attachments/*/att.bin) echo yes;; *) echo "$APATH";; esac)" yes
curl -s -b $CJ "$B$AURL" -o /tmp/att.back
check "attachment (1.2 MB, 3 chunks) round-trips via its Drive URL" "$(cmp -s /tmp/att.bin /tmp/att.back && echo same)" same
check "attachment visible in the Drive listing" "$(curl -s -b $CJ "$B/api/drive/list?path=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1].rsplit('/',1)[0]))" "$APATH")" | grep -q '"att.bin"' && echo yes)" yes
check "legacy /api/files/:id is gone" "$(code -b $CJ $B/api/files/abc)" 404

# Drive API
check "drive list root" "$(code -b $CJ "$B/api/drive/list?path=/")" 200
check "drive without session -> 401" "$(code "$B/api/drive/list?path=/")" 401
check "drive mkdir" "$(code -b $CJ -XPOST $B/api/drive/mkdir -H "$J" -d '{"path":"/SmokeDir"}')" 200
ID=$(curl -s -b $CJ -XPOST $B/api/drive/upload-init -H "$J" -d '{"path":"/SmokeDir/a.txt","size":5,"mime":"text/plain"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
check "drive upload-piece" "$(code -b $CJ -XPOST "$B/api/drive/upload-piece?id=$ID&seq=0" --data-binary 'hello')" 200
check "drive upload-finish" "$(code -b $CJ -XPOST $B/api/drive/upload-finish -H "$J" -d "{\"id\":$ID,\"size\":5}")" 200
check "drive download" "$(curl -s -b $CJ "$B/api/drive/download?path=/SmokeDir/a.txt")" hello
check "drive move (rename)" "$(code -b $CJ -XPOST $B/api/drive/move -H "$J" -d '{"from":"/SmokeDir/a.txt","to":"/SmokeDir/b.txt"}')" 200
check "drive copy" "$(code -b $CJ -XPOST $B/api/drive/copy -H "$J" -d '{"from":"/SmokeDir/b.txt","to":"/SmokeDir/c.txt"}')" 200
check "drive usage counts files" "$(curl -s -b $CJ $B/api/drive/usage | python3 -c 'import sys,json;print("yes" if json.load(sys.stdin)["files"]>=2 else "no")')" yes
check "drive delete folder" "$(code -b $CJ -XPOST $B/api/drive/delete -H "$J" -d '{"path":"/SmokeDir"}')" 200

# WebDAV
AU="$U:$P"
check "dav PROPFIND no auth -> 401" "$(code -XPROPFIND -H 'Depth: 1' $B/dav/)" 401
check "dav PROPFIND wrong auth -> 401" "$(code -u "$U:wrong" -XPROPFIND -H 'Depth: 1' $B/dav/)" 401
check "dav GET no auth -> 401" "$(code $B/dav/)" 401
check "dav PROPFIND root -> 207" "$(code -u "$AU" -XPROPFIND -H 'Depth: 1' $B/dav/)" 207
check "dav MKCOL" "$(code -u "$AU" -XMKCOL $B/dav/DavDir)" 201
check "dav PUT" "$(code -u "$AU" -T /tmp/att.bin $B/dav/DavDir/blob.bin)" 201
curl -s -u "$AU" $B/dav/DavDir/blob.bin -o /tmp/dav.back
check "dav GET round-trips 1.2 MB" "$(cmp -s /tmp/att.bin /tmp/dav.back && echo same)" same
check "dav PROPFIND folder lists file" "$(curl -s -u "$AU" -XPROPFIND -H 'Depth: 1' $B/dav/DavDir/ | grep -q 'blob.bin' && echo yes)" yes
check "dav MOVE" "$(code -u "$AU" -XMOVE -H "Destination: $B/dav/DavDir/moved.bin" $B/dav/DavDir/blob.bin)" 201
check "dav GET moved" "$(code -u "$AU" $B/dav/DavDir/moved.bin)" 200
check "dav COPY" "$(code -u "$AU" -XCOPY -H "Destination: $B/dav/DavDir/copy.bin" $B/dav/DavDir/moved.bin)" 201
check "dav DELETE" "$(code -u "$AU" -XDELETE $B/dav/DavDir)" 204
check "dav GET deleted -> 404" "$(code -u "$AU" $B/dav/DavDir/moved.bin)" 404
check "dav OPTIONS (auth) -> DAV header" "$(curl -s -o /dev/null -D - -u "$AU" -XOPTIONS $B/dav/ | grep -qi '^dav: 1, 2' && echo yes)" yes

echo "passed=$pass failed=$fail"
rm -f "$CJ"
[ $fail -eq 0 ]
