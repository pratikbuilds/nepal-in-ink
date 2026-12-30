#!/bin/sh
# Draws the landscapes. All the drawing is done by the Blood code in src/, on the engine of Gothic World.
#   ./build.sh                 the program only
#   ./build.sh pictures ROOM   large pictures
#   ./build.sh page ROOM       what the page loads
#   ./build.sh site            only what a web server needs, in .site/
#   ./build.sh ink             the inking program the page runs: Blood compiled to WebAssembly
set -eu
cd "$(dirname "$0")"
if [ "${1:-}" = site ]; then
    rm -rf .site && mkdir -p .site && cp index.html LICENSE .site/ && cp -R page .site/page
    exit 0
fi
mkdir -p .tools
B="${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}"
BLOOD_CPU=native "$B" build city.bake.main -o .tools/bake 2>&1 | grep -v '^ok' || true
what=${1:-none}; [ $# -gt 0 ] && shift
if [ "$what" = ink ]; then
    t=$(mktemp -d)
    BLOOD_WASM_LD="${BLOOD_WASM_LD:-/opt/homebrew/bin/wasm-ld}" "$B" build city.web --target wasm32-unknown-unknown --emit cdylib -o "$t/ink.wasm"
    .tools/bake ink page "$t/ink.wasm"
    exit 0
fi
rooms="khumbu phewa gorge terraces swayambhu chitwan boudha durbar pashupati"
for r in ${*:-$rooms}; do
    [ "$what" = pictures ] && mkdir -p pictures && .tools/bake "$r" "pictures/$r.png" 90 0.97 40 4096
    [ "$what" = page ] && .tools/bake page page "$r" && .tools/bake cast page "$r"
    :
done
