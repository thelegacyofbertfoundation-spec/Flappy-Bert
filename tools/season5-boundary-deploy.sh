#!/bin/bash
# Season 5 boundary deploy — runs at ~00:02 UTC 2026-09-01 (scheduled via `at`).
# 1. Snapshots the FINAL Summer Session standings (for the owner's top-5 payout).
# 2. Pushes the reviewed Season 5 balance package (pinned SHA) to main -> Render deploy.
# Cancel with: atrm <job id>   (atq lists jobs)
set -u
LOG=/opt/Flappy-Bert/tools/season5-boundary-deploy.log
SHA_FILE=/opt/Flappy-Bert/tools/season5-deploy-sha
exec >>"$LOG" 2>&1
echo "=== season5-boundary-deploy $(date -u +%FT%TZ) ==="

# Guard: never fire before the boundary.
NOW=$(date -u +%s); BOUNDARY=$(date -u -d '2026-09-01T00:00:00Z' +%s)
if [ "$NOW" -lt "$BOUNDARY" ]; then echo "ABORT: before boundary"; exit 1; fi

# 1. Final Summer standings snapshot (retry a few times; API is public+rate-limited).
for i in 1 2 3; do
  if curl -s -m 15 https://flappy-bert.onrender.com/api/tournament/summer-session-2026 \
      -o /opt/Flappy-Bert/docs/verification/summer-session-final-standings.json; then
    echo "standings snapshot OK (try $i)"; break
  fi; sleep 20
done

# 2. Push the pinned, Codex-reviewed SHA only.
SHA=$(cat "$SHA_FILE")
cd /opt/Flappy-Bert || exit 1
if git -c credential.helper= -c credential.helper='!gh auth git-credential' \
    push origin "${SHA}:main"; then
  echo "pushed ${SHA} to main"
else
  echo "PUSH FAILED for ${SHA} — deploy manually: git push origin ${SHA}:main"
fi
echo "=== done $(date -u +%FT%TZ) ==="
