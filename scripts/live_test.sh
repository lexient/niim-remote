#!/usr/bin/env bash
set -uo pipefail
BASE=${1:-http://127.0.0.1:8740}
PNG='iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAYAAAC8/X7cAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAFjSURBVFiF1Zc9ioNAGIa/zCyazkNY2KSIpNAjJCew9AiWg5VljpQcIIKChBQWknMEoiK8qXZZd3Vdf8joC9PJM/PMDOP3rQCAFhwmewFjs3iBj64P0jSl0+lEcRxTFEVERGTbNtm2Tfv9njabzTvW2R605Pl8QggBzjmIqHFwzuH7PsqybMN8pY3Rd/ziNk12u91gGMa/oaZp4nq9zkPg8XhA1/XeYF3XURSFfAHP8wbDhRByBcIwBGNsMJwxhsvlIk/AcZzRE7iu+1aB2n8gy7LRr9oUjF75bqNp2ugd0jRN3gms1+vRGzIFo09qAtvtdjRwCkafLF6gdqmyLIOqqoPvp6IouN/v8p5RAAiCYDD8eDw2Lv6tAnmeY7fb9QabpomqquQLAECSJH9WoT8H53w+xdxnyrKE7/ud5bQQQmo5vUJHT5ymKZ3PZ4qiqNbQWJZFh8NBekPTKTD3LL4nXrzAC0vNp37aHS2YAAAAAElFTkSuQmCC'
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
pass=0; fail=0

check() {
  local name=$1 want=$2 type=$3; shift 3
  local got; got=$(curl -sS -m 120 -o "$TMP/out" -w '%{http_code} %{content_type}' "$@" 2>&1)
  if [[ $got == "$want $type"* ]]; then pass=$((pass+1)); printf 'ok    %s\n' "$name"
  else fail=$((fail+1)); printf 'FAIL  %s: got %s: %s\n' "$name" "$got" "$(head -c 200 "$TMP/out")"; fi
}
J=(-H 'Content-Type: application/json')
echo "$PNG" | base64 -d > "$TMP/t.png"

check "GET /health"               200 application/json "$BASE/health"
check "GET /api"                  200 application/json "$BASE/api"
check "GET / (web page)"          200 text/html "$BASE/"
check "GET /preview?text"         200 image/png "$BASE/preview?text=Hi&border=1&bold=1"
check "POST /preview json text"   200 image/png "${J[@]}" -d '{"text":"Jam\nJars","border":true}' "$BASE/preview"
check "POST /preview text/plain"  200 image/png -H 'Content-Type: text/plain' -d 'Hello there' "$BASE/preview"
check "POST /preview image/png"   200 image/png -H 'Content-Type: image/png' --data-binary @"$TMP/t.png" "$BASE/preview"
check "POST /preview json image"  200 image/png "${J[@]}" -d "{\"image\":\"data:image/png;base64,$PNG\"}" "$BASE/preview"
check "GET /preview realistic"     200 image/png "$BASE/preview?text=Hi&realistic=1"
check "POST /preview image realistic" 200 image/png -H 'Content-Type: image/png' --data-binary @"$TMP/t.png" "$BASE/preview?realistic=1"
w=$(curl -sS -m 60 -o /dev/null -D - "$BASE/preview?realistic=1&text=$(python3 -c 'import urllib.parse;print(urllib.parse.quote("word "*40))')" | tr -d '\r' | sed -n 's/^[Xx]-[Ll]abel-[Ww]arnings: //p')
if [[ $w == '['*'"'* ]]; then pass=$((pass+1)); echo "ok    realistic warnings header ($w)" | cut -c1-110; else fail=$((fail+1)); echo "FAIL  realistic warnings header: '$w'"; fi
SVG='<svg viewBox="0 0 240 96"><icon name="carrot" x="22" y="4" size="32"/><text x="60" y="30" font-family="Sans" font-weight="bold" font-size="22">Carrots</text><text x="225" y="88" text-anchor="end" font-family="Mono" font-size="14">28/11/26</text></svg>'
SVGJ=$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$SVG")
check "POST /preview json svg"    200 image/png "${J[@]}" -d "{\"svg\":$SVGJ}" "$BASE/preview?realistic=1"
check "POST /preview svg body"    200 image/png -H 'Content-Type: image/svg+xml' --data-binary "$SVG" "$BASE/preview"
check "svg unknown icon -> 400"   400 application/json -H 'Content-Type: image/svg+xml' --data-binary '<svg><icon name="fridge"/></svg>' "$BASE/preview"
check "svg file link -> 400"      400 application/json -H 'Content-Type: image/svg+xml' --data-binary '<svg><image href="file:///etc/passwd"/></svg>' "$BASE/preview"
check "svg entity -> 400"         400 application/json -H 'Content-Type: image/svg+xml' --data-binary '<!DOCTYPE x [<!ENTITY a "b">]><svg/>' "$BASE/preview"
check "bad image -> 400"          400 application/json -H 'Content-Type: image/png' --data-binary notanimage "$BASE/preview"
check "bad json -> 400"           400 application/json "${J[@]}" -d '{oops' "$BASE/preview"
check "empty text -> 400"         400 application/json "${J[@]}" -d '{"text":"  "}' "$BASE/preview"
check "copies 0 -> 400"           400 application/json "${J[@]}" -d '{"text":"x","copies":0}' "$BASE/print"
check "copies 999 -> 400"         400 application/json "${J[@]}" -d '{"text":"x","copies":999}' "$BASE/print"
check "unknown field -> 400"      400 application/json "${J[@]}" -d '{"text":"x","quantity":1}' "$BASE/print"
check "cross-site print -> 403"   403 application/json -H 'Origin: https://example.com' -d 'x' "$BASE/print"
check "unknown path -> 404"       404 application/json "$BASE/nope"
check "GET /mcp -> 405"           405 application/json "$BASE/mcp"
check "OPTIONS -> 405"            405 application/json -X OPTIONS "$BASE/print"

mcp() {
  local name=$1 assert=$2 body=$3
  local out; out=$(curl -sS -m 120 -X POST "$BASE/mcp" "${J[@]}" -H 'Accept: application/json, text/event-stream' -d "$body" | sed -n 's/^data: //p')
  if python3 -c "import json,sys; r=json.loads(sys.argv[1]).get('result',{}); sys.exit(0 if ($assert) else 1)" "$out" 2>/dev/null
  then pass=$((pass+1)); printf 'ok    %s\n' "$name"
  else fail=$((fail+1)); printf 'FAIL  %s: %s\n' "$name" "${out:0:300}"; fi
}
call() { printf '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"%s","arguments":%s}}' "$1" "$2"; }

mcp "mcp initialize" "r['serverInfo']['name']=='niim-remote' and 'preview' in r.get('instructions','') and '<icon' in r.get('instructions','')" \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}'
mcp "mcp tools/list" "sorted(t['name'] for t in r['tools'])==['preview','print','printer_status']" \
  '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
mcp "mcp preview text"         "r['content'][0]['mimeType']=='image/png' and r['content'][1]['type']=='text'" "$(call preview '{"text":"Hello","border":true}')"
mcp "mcp preview image"        "r['content'][0]['mimeType']=='image/png' and 'grey' not in r['content'][1]['text']" "$(call preview "{\"image\":\"$PNG\"}")"
mcp "mcp preview long word"    "'No print problems' in r['content'][1]['text']" "$(call preview '{"text":"Pneumonoultramicroscopicsilicovolcanoconiosis"}')"
mcp "mcp preview svg"          "r['content'][0]['mimeType']=='image/png' and 'No print problems' in r['content'][1]['text']" "$(call preview "{\"svg\":$SVGJ}")"
mcp "mcp preview svg+text"     "r.get('isError')" "$(call preview "{\"svg\":$SVGJ,\"text\":\"x\"}")"
mcp "mcp unknown icon"         "r.get('isError') and 'refrigerator' in r['content'][0]['text']" "$(call preview '{"svg":"<svg><icon name=\"fridge\"/></svg>"}')"
mcp "mcp preview nothing"      "r.get('isError')" "$(call preview '{}')"
mcp "mcp preview both"         "r.get('isError')" "$(call preview "{\"text\":\"x\",\"image\":\"$PNG\"}")"
mcp "mcp preview bad image"    "r.get('isError')" "$(call preview '{"image":"bm90YW5pbWFnZQ=="}')"
mcp "mcp print copies 50"      "r.get('isError')" "$(call print '{"text":"x","copies":50}')"
mcp "mcp printer_status"       "'online' in json.loads(r['content'][0]['text'])" "$(call printer_status '{}')"

if [[ ${2:-} == print ]]; then
  mcp "mcp print text (prints 1)"     "not r.get('isError') and 'Printed 1' in r['content'][0]['text'] and r['content'][1]['mimeType']=='image/png'" "$(call print '{"text":"API test","border":true}')"
  mcp "mcp print image (prints 2)"    "not r.get('isError') and 'Printed 2' in r['content'][0]['text'] and r['content'][1]['mimeType']=='image/png'" "$(call print "{\"image\":\"$PNG\",\"copies\":2}")"
fi

echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
