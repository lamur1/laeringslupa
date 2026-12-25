#!/bin/bash
# Prøver content.js mot en etterlignet side (oppdiktede elever, ingen kontakt med Canvas).
# Bruk: test/kjor.sh [mappe for skjermbilde]
cd "$(dirname "$0")" || exit 1
UT=${1:-$(mktemp -d)}; mkdir -p "$UT"; P=$(mktemp -d)
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; S="file://$PWD/courses/1/gradebook/side.html"
chrome() { "$C" --headless=new --user-data-dir="$P/$1" --no-first-run --virtual-time-budget=60000 "${@:2}" 2>/dev/null; }
chrome a --window-size=700,500 --dump-dom "$S" > "$UT/ut.txt" &
chrome b --window-size=460,230 --force-device-scale-factor=3 --screenshot="$UT/lupa.png" "$S?uten#mynt" >/dev/null &
chrome c --window-size=460,230 --force-device-scale-factor=3 --screenshot="$UT/lupa_uten_mynt.png" "$S?uten&smal#mynt" >/dev/null &
wait; rm -rf "$P"
sed -n '/id="ut"/,/<\/pre>/p' "$UT/ut.txt" | grep -E '^OK|FEIL|KRASJ|SLUTT|venter' | awk '/^OK/{n++;next}{print}END{print n+0" OK"}'
