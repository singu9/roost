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

# Attachments are Drive files (/Attachments/<name>, stored chunked in roost-files)
head -c 1200000 /dev/urandom > /tmp/att.bin
ATT=$(curl -s -b $CJ -F "file=@/tmp/att.bin;type=application/octet-stream" -F "note_id=$A" $B/api/files)
AURL=$(echo "$ATT" | python3 -c 'import sys,json;print(json.load(sys.stdin)["file"]["url"])')
APATH=$(echo "$ATT" | python3 -c 'import sys,json;print(json.load(sys.stdin)["file"]["path"])')
check "attachment saved under /Attachments/" "$(case "$APATH" in /Attachments/att.bin) echo yes;; *) echo "$APATH";; esac)" yes
curl -s -b $CJ "$B$AURL" -o /tmp/att.back
check "attachment (1.2 MB, 3 chunks) round-trips via its Drive URL" "$(cmp -s /tmp/att.bin /tmp/att.back && echo same)" same
check "attachment visible in the Drive listing" "$(curl -s -b $CJ "$B/api/drive/list?path=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1].rsplit('/',1)[0]))" "$APATH")" | grep -q '"att.bin"' && echo yes)" yes

# HTTP Range on Drive file routes (att.bin = 1,200,000 bytes = 3 chunks of 512 KiB)
hdr() { curl -s -o /dev/null -D - "$@" | tr -d '\r' | tr 'A-Z' 'a-z'; }
rng() { curl -s -b $CJ -H "Range: $2" "$1" -o /tmp/rng.out -w '%{http_code}'; }
check "file route advertises Accept-Ranges" "$(hdr -b $CJ "$B$AURL" | grep -c '^accept-ranges: bytes')" 1
check "file route HEAD -> 200 + full length" "$(hdr -b $CJ -I "$B$AURL" | grep '^content-length:' | awk '{print $2}')" 1200000
check "range bytes=0-99 -> 206" "$(rng "$B$AURL" 'bytes=0-99')" 206
check "range bytes=0-99 bytes match" "$(cmp -s /tmp/rng.out <(head -c 100 /tmp/att.bin) && echo same)" same
check "range Content-Range header" "$(hdr -b $CJ -H 'Range: bytes=0-99' "$B$AURL" | grep '^content-range:' | awk '{print $2" "$3}')" "bytes 0-99/1200000"
check "range Content-Length header" "$(hdr -b $CJ -H 'Range: bytes=0-99' "$B$AURL" | grep '^content-length:' | awk '{print $2}')" 100
check "range across chunk boundary -> 206" "$(rng "$B$AURL" 'bytes=524000-525000')" 206
check "range across chunk boundary bytes match" "$(cmp -s /tmp/rng.out <(tail -c +524001 /tmp/att.bin | head -c 1001) && echo same)" same
check "range across two boundaries bytes match" "$(rng "$B$AURL" 'bytes=100-1100000' >/dev/null; cmp -s /tmp/rng.out <(tail -c +101 /tmp/att.bin | head -c 1099901) && echo same)" same
check "suffix range bytes=-500 -> 206" "$(rng "$B$AURL" 'bytes=-500')" 206
check "suffix range bytes match" "$(cmp -s /tmp/rng.out <(tail -c 500 /tmp/att.bin) && echo same)" same
check "open range bytes=1048570- -> 206 tail" "$(rng "$B$AURL" 'bytes=1048570-' >/dev/null; cmp -s /tmp/rng.out <(tail -c +1048571 /tmp/att.bin) && echo same)" same
check "unsatisfiable range -> 416" "$(rng "$B$AURL" 'bytes=5000000-')" 416
check "416 carries Content-Range bytes */size" "$(hdr -b $CJ -H 'Range: bytes=5000000-' "$B$AURL" | grep '^content-range:' | awk '{print $2" "$3}')" "bytes */1200000"
check "download route range -> 206 + bytes" "$(rng "$B/api/drive/download?path=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$APATH")" 'bytes=600000-600009' ; cmp -s /tmp/rng.out <(tail -c +600001 /tmp/att.bin | head -c 10) && echo ' same')" "206 same"
check "If-Range with a stale etag -> full 200" "$(curl -s -b $CJ -H 'Range: bytes=0-9' -H 'If-Range: "nope"' "$B$AURL" -o /dev/null -w '%{http_code}')" 200
printf '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' > /tmp/x.svg
SVGURL=$(curl -s -b $CJ -F "file=@/tmp/x.svg;type=image/svg+xml" -F "note_id=$A" $B/api/files | python3 -c 'import sys,json;print(json.load(sys.stdin)["file"]["url"])')
check "SVG still served as an attachment (octet-stream)" "$(hdr -b $CJ "$B$SVGURL" | grep -E '^content-(type|disposition):' | awk '{print $2}' | tr -d ';' | sort | tr '\n' ' ')" "application/octet-stream attachment "
check "PDF/media file route frameable by the app only" "$(hdr -b $CJ "$B$AURL" | grep '^x-frame-options:' | awk '{print $2}')" sameorigin
# Share route: the shared note links the attachment, so /s/<slug>/file/... serves it with ranges.
V2=$(curl -s -b $CJ $B/api/notes/$A | python3 -c 'import sys,json;print(json.load(sys.stdin)["note"]["version"])')
curl -s -o /dev/null -b $CJ -XPATCH $B/api/notes/$A -H "$J" -d "{\"content\":\"# Alpha v2\\nsee [[Smoke Beta]] #smoketag\\n[att]($AURL)\",\"base_version\":$V2}"
SLUG=$(curl -s -b $CJ -XPOST $B/api/shares -H "$J" -d "{\"note_id\":\"$A\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["share"]["slug"])')
SURL="$B/s/$SLUG/file${AURL#/api/drive/file}"
check "share file route range -> 206" "$(curl -s -H 'Range: bytes=524280-524300' "$SURL" -o /tmp/rng.out -w '%{http_code}')" 206
check "share file route range bytes match" "$(cmp -s /tmp/rng.out <(tail -c +524281 /tmp/att.bin | head -c 21) && echo same)" same
check "share file route unsatisfiable -> 416" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Range: bytes=-0' "$SURL")" 416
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
check "dav GET range across chunk boundary -> 206" "$(curl -s -u "$AU" -H 'Range: bytes=524200-524400' $B/dav/DavDir/blob.bin -o /tmp/rng.out -w '%{http_code}')" 206
check "dav GET range bytes match" "$(cmp -s /tmp/rng.out <(tail -c +524201 /tmp/att.bin | head -c 201) && echo same)" same
check "dav GET suffix range bytes match" "$(curl -s -u "$AU" -H 'Range: bytes=-1000' $B/dav/DavDir/blob.bin -o /tmp/rng.out; cmp -s /tmp/rng.out <(tail -c 1000 /tmp/att.bin) && echo same)" same
check "dav GET invalid range -> 416" "$(curl -s -o /dev/null -w '%{http_code}' -u "$AU" -H 'Range: bytes=1200000-' $B/dav/DavDir/blob.bin)" 416
check "dav HEAD Accept-Ranges bytes" "$(hdr -u "$AU" -I $B/dav/DavDir/blob.bin | grep -c '^accept-ranges: bytes')" 1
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
