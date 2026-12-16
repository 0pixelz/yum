#!/usr/bin/env bash
# Runs the online tests against local Firebase emulators: full two-player
# matches in every mode, a disconnect and return, and matchmaking with a crowd
# of players pressing Find Match together. Needs Java and Node. Nothing here
# touches the live game.
#   bash tests/run-online.sh
set -u
cd "$(dirname "$0")/.."
FB="${FIREBASE_BIN:-npx -y firebase-tools@13}"
PORT="${PORT:-8791}"
LOG="$(mktemp -d)"
[ -d functions/node_modules ] || (cd functions && npm install --no-audit --no-fund >/dev/null)
python3 -m http.server "$PORT" >"$LOG/http.log" 2>&1 &
HTTP=$!
$FB emulators:start --config firebase.test.json --only auth,database,functions --project demo-yamio >"$LOG/emu.log" 2>&1 &
EMU=$!
trap 'kill $HTTP $EMU 2>/dev/null; wait $EMU 2>/dev/null; rm -f firebase-debug.log database-debug.log' EXIT
for i in $(seq 1 240); do grep -q "All emulators ready" "$LOG/emu.log" && break; sleep 1; done
if ! grep -q "All emulators ready" "$LOG/emu.log"; then echo "Emulators did not start:"; tail -20 "$LOG/emu.log"; exit 1; fi
BASE="http://localhost:$PORT"
FAIL=0
node tests/online.js "$BASE" || FAIL=1
node tests/online-modes.js "$BASE" || FAIL=1
node tests/online-disconnect.js "$BASE" || FAIL=1
node tests/ranked.js "$BASE" || FAIL=1
node tests/matchmaking-load.js "$BASE" "${CROWD:-16}" same 0 || FAIL=1
node tests/matchmaking-load.js "$BASE" "${CROWD:-16}" mixed 8000 || FAIL=1
exit $FAIL
