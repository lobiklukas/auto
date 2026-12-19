#!/usr/bin/env bash
# Starts the full dev stack (alchemy dev: D1 + API Worker + Vite UI + executor) in
# its own process group, waits until the UI and API answer, and records the pid.
#
#   .pi/skills/verify-auto/scripts/launch.sh           # keep existing local D1 data
#   .pi/skills/verify-auto/scripts/launch.sh --fresh   # move local D1 aside first (empty DB)
#
# Fixed ports (one instance per checkout/machine): 5173 UI+API edge, 1337 API
# Worker, 4774 Effect UI DevTools. Refuses to start if 5173 is already taken.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
STATE=.verify
mkdir -p "$STATE"

if lsof -nP -iTCP:5173 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "launch: port 5173 is already in use; run doctor.sh (or cleanup.sh if it is ours)" >&2
  exit 1
fi

if [[ "${1:-}" == "--fresh" && -d .alchemy/local/d1 ]]; then
  backup="$STATE/d1-backup-$(date +%Y%m%d-%H%M%S)"
  mv .alchemy/local/d1 "$backup"
  echo "launch: moved local D1 to $backup"
fi

# A stable dev key so the Secrets page works (secrets stay readable across restarts).
[[ -f "$STATE/secret-key" ]] || openssl rand -base64 32 >"$STATE/secret-key"
export AUTO_SECRET_KEY="${AUTO_SECRET_KEY:-$(cat "$STATE/secret-key")}"

set -m # own process group for the mise parent; cleanup walks the descendant tree (tree.sh)
nohup mise run dev >"$STATE/dev.log" 2>&1 &
echo $! >"$STATE/dev.pid"
set +m

for _ in $(seq 1 120); do
  if grep -q "Done: .* succeeded" "$STATE/dev.log" 2>/dev/null &&
    curl -fsS http://127.0.0.1:5173/api/health >/dev/null 2>&1 &&
    curl -fsS http://127.0.0.1:5173/ | grep -q 'id="root"'; then
    echo "launch: ready at http://127.0.0.1:5173 (pid $(cat "$STATE/dev.pid"), log $STATE/dev.log)"
    exit 0
  fi
  if ! kill -0 "$(cat "$STATE/dev.pid")" 2>/dev/null; then
    echo "launch: dev stack exited; tail of $STATE/dev.log:" >&2
    tail -30 "$STATE/dev.log" >&2
    exit 1
  fi
  sleep 1
done
echo "launch: not ready after 120 s; see $STATE/dev.log" >&2
exit 1
