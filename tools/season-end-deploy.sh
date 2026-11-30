#!/bin/bash
# Season-end deploy — runs at ~00:02 UTC 2026-12-01 (scheduled via `at`).
# The Autumn Arc ends at 00:00 UTC and NO tournament follows it (owner decision
# 2026-11-30: next season is the Flappy Bert app). This job waits for the
# boundary so the redeploy (which drops in-memory game sessions) cannot touch a
# final-hours prize run, then:
# 1. Snapshots the FINAL Autumn Arc standings (payout evidence; not
#    deploy-blocking — standings stay reproducible from the DB).
# 2. Pushes the reviewed, pinned SHA to main -> Render auto-deploy.
# 3. Polls production until the new page is live and reports what it sees.
# Cancel with: atrm <job id>   (atq lists jobs)
set -u
export HOME=/root
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
REPO=/opt/Flappy-Bert
LOG=$REPO/tools/season-end-deploy.log
SHA_FILE=$REPO/tools/season-end-deploy-sha
SNAP=$REPO/docs/verification/season-end/autumn-arc-final-standings.json
BASE=https://flappy-bert.onrender.com
exec >>"$LOG" 2>&1
echo "=== season-end-deploy $(date -u +%FT%TZ) ==="
FAIL=0

# Guard: never fire before the boundary.
NOW=$(date -u +%s); BOUNDARY=$(date -u -d '2026-12-01T00:00:00Z' +%s)
if [ "$NOW" -lt "$BOUNDARY" ]; then echo "ABORT: before boundary"; exit 1; fi

# 1. Final Autumn Arc standings snapshot.
SNAP_OK=0
for i in 1 2 3 4; do
  if curl --fail -s -m 20 "$BASE/api/tournament/autumn-arc-2026" -o "${SNAP}.tmp" \
     && python3 -c "import json; d=json.load(open('${SNAP}.tmp')); assert 'entries' in d, 'no entries key'"; then
    mv "${SNAP}.tmp" "$SNAP"
    echo "standings snapshot OK (try $i): $(python3 -c "import json; d=json.load(open('$SNAP')); print(len(d['entries']), 'entries; status', d['tournament'].get('status'))")"
    SNAP_OK=1; break
  fi
  echo "snapshot try $i failed"; sleep 30
done
if [ "$SNAP_OK" -ne 1 ]; then
  echo "SNAPSHOT FAILED after 4 tries — standings remain reproducible from the DB; pull them manually."
  FAIL=1
fi

# 2. Push the pinned, reviewed SHA only — and only as a fast-forward of what
#    is on main right now (a plain push refuses anything else).
SHA=$(cat "$SHA_FILE") || { echo "PUSH ABORT: no SHA file"; exit 1; }
cd "$REPO" || exit 1
# The pinned commit must carry the new server files — bot.js requires them at
# startup, so a commit without them would crash production on boot.
abort_push() { echo "PUSH ABORT: $1"; echo "=== done rc=1 $(date -u +%FT%TZ) ==="; exit 1; }
for f in lib/tournament-pause.js lib/prize-claim.js; do
  git cat-file -e "${SHA}:${f}" 2>/dev/null || abort_push "${SHA} does not contain ${f}"
done
# ...and the matching halves of the feature (config entry, table, route, client).
git show "${SHA}:tournaments.json" | grep -q '"prizeClaim"'        || abort_push "tournaments.json at ${SHA} has no prizeClaim entry"
git show "${SHA}:db.js"            | grep -q 'prize_claim_codes'   || abort_push "db.js at ${SHA} has no prize_claim_codes table"
git show "${SHA}:bot.js"           | grep -q "/api/prize-claims"   || abort_push "bot.js at ${SHA} has no prize-claims route"
git show "${SHA}:flappy_bert.html" | grep -q 'id="prizeClaimSection"' || abort_push "flappy_bert.html at ${SHA} has no claim card"
if git -c credential.helper= -c credential.helper='!gh auth git-credential' \
    push origin "${SHA}:main"; then
  echo "pushed ${SHA} to main"
else
  echo "PUSH FAILED for ${SHA} — deploy manually: git push origin ${SHA}:main"
  echo "=== done rc=1 $(date -u +%FT%TZ) ==="
  exit 1
fi

# 3. Wait for Render to serve the new page (build takes a few minutes), then
#    record what production says. Up to ~25 min.
LIVE=0
for i in $(seq 1 50); do
  sleep 30
  N=$(curl -s -m 25 "$BASE/game" | grep -c 'id="appSoonNote"')
  if [ "$N" -ge 1 ]; then LIVE=1; echo "new page LIVE after ~$((i*30))s"; break; fi
done
if [ "$LIVE" -ne 1 ]; then
  echo "VERIFY FAILED: /game still lacks the app-coming-soon notice after 25 min — check the Render dashboard."
  FAIL=1
fi
echo "featured: $(curl -s -m 20 "$BASE/api/tournaments/featured")"
# Every tournament production knows about must be over — a stray live/scheduled
# row would keep the "app coming soon" notice hidden and mean a tournament is
# still (or about to be) running.
if curl --fail -s -m 20 "$BASE/api/tournaments" | python3 -c "
import json, sys
ts = json.load(sys.stdin)['tournaments']
print('statuses:', [(t['id'], t['status']) for t in ts])
sys.exit(0 if ts and all(t['status'] == 'ended' for t in ts) else 1)"; then
  echo "all tournaments ended: OK"
else
  echo "VERIFY FAILED: production still has a tournament that is not 'ended' (or the list could not be read)."
  FAIL=1
fi
# The prize-claim route must exist and must refuse an unsigned request (403).
# The previous server has no such route (404), so this also proves the new one is up.
CLAIM_HTTP=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/prize-claims")
if [ "$CLAIM_HTTP" = "403" ]; then
  echo "prize-claims route live and refusing unsigned requests: OK"
else
  echo "VERIFY FAILED: POST /api/prize-claims without identity returned HTTP $CLAIM_HTTP (expected 403)."
  FAIL=1
fi
echo "=== done rc=${FAIL} $(date -u +%FT%TZ) ==="
exit "$FAIL"
