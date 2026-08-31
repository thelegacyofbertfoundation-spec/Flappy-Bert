#!/bin/bash
# Season 5 boundary deploy — runs at ~00:02 UTC 2026-09-01 (scheduled via `at`).
# 1. Snapshots the FINAL Summer Session standings (payout evidence — but NOT
#    deploy-blocking: the standings are reproducible any time later from the
#    timestamped DB rows, so a down API must not stop the season deploy).
# 2. Pushes the reviewed Season 5 package (pinned SHA) to main -> Render deploy.
# Cancel with: atrm <job id>   (atq lists jobs)
set -u
# Pin the env explicitly — `at` snapshots the submitting shell's env, but a
# root at-job must not depend on that (gh auth needs HOME; git/gh need PATH).
export HOME=/root
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
LOG=/opt/Flappy-Bert/tools/season5-boundary-deploy.log
SHA_FILE=/opt/Flappy-Bert/tools/season5-deploy-sha
SNAP=/opt/Flappy-Bert/docs/verification/season5/summer-session-final-standings.json
exec >>"$LOG" 2>&1
echo "=== season5-boundary-deploy $(date -u +%FT%TZ) ==="
FAIL=0

# Guard: never fire before the boundary.
NOW=$(date -u +%s); BOUNDARY=$(date -u -d '2026-09-01T00:00:00Z' +%s)
if [ "$NOW" -lt "$BOUNDARY" ]; then echo "ABORT: before boundary"; exit 1; fi

# 1. Final Summer standings snapshot: HTTP failures rejected (--fail), JSON
#    validated, written atomically. Snapshot failure is logged loudly but does
#    not block the push (see header note).
SNAP_OK=0
for i in 1 2 3 4; do
  if curl --fail -s -m 20 \
      https://flappy-bert.onrender.com/api/tournament/summer-session-2026 \
      -o "${SNAP}.tmp" \
     && python3 -c "import json,sys; d=json.load(open('${SNAP}.tmp')); assert 'entries' in d, 'no entries key'" ; then
    mv "${SNAP}.tmp" "$SNAP"
    echo "standings snapshot OK (try $i): $(python3 -c "import json; d=json.load(open('$SNAP')); print(len(d['entries']), 'entries')")"
    SNAP_OK=1; break
  fi
  echo "snapshot try $i failed"; sleep 30
done
if [ "$SNAP_OK" -ne 1 ]; then
  echo "SNAPSHOT FAILED after 4 tries — standings remain reproducible from the DB (played_at < boundary); pull them manually."
  FAIL=1
fi

# 2. Push the pinned, Codex-reviewed SHA only. Push failure = script failure.
SHA=$(cat "$SHA_FILE") || { echo "PUSH ABORT: no SHA file"; exit 1; }
cd /opt/Flappy-Bert || exit 1
if git -c credential.helper= -c credential.helper='!gh auth git-credential' \
    push origin "${SHA}:main"; then
  echo "pushed ${SHA} to main"
else
  echo "PUSH FAILED for ${SHA} — deploy manually: git push origin ${SHA}:main"
  FAIL=1
fi
echo "=== done rc=${FAIL} $(date -u +%FT%TZ) ==="
exit "$FAIL"
