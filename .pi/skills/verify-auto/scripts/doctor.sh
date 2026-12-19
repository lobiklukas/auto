#!/usr/bin/env bash
# Read-only: is the dev stack on 5173 ours, up, and usable?
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
ok=0
pid=$(cat .verify/dev.pid 2>/dev/null || echo "")
if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
  echo "✓ dev stack pid $pid alive ($(.pi/skills/verify-auto/scripts/tree.sh "$pid" | wc -l | tr -d ' ') processes)"
else
  echo "✗ no live dev stack started by launch.sh (.verify/dev.pid)"; ok=1
fi
listener=$(lsof -nP -iTCP:5173 -sTCP:LISTEN -t 2>/dev/null | head -1)
if [[ -z "$listener" ]]; then
  echo "✗ nothing listens on 5173"; ok=1
elif [[ -n "$pid" ]] && grep -qx "$listener" <<<"$(.pi/skills/verify-auto/scripts/tree.sh "$pid")"; then
  echo "✓ 5173 owned by our dev stack (listener pid $listener)"
else
  echo "! 5173 is held by pid $listener, not by our dev stack — do not drive or kill it"; ok=1
fi
if health=$(curl -fsS http://127.0.0.1:5173/api/health 2>/dev/null); then
  echo "✓ /api/health → $health"
else
  echo "✗ /api/health failed"; ok=1
fi
if curl -fsS http://127.0.0.1:5173/ 2>/dev/null | grep -q 'id="root"'; then
  echo "✓ UI shell served"
else
  echo "✗ UI shell not served"; ok=1
fi
if n=$(curl -fsS http://127.0.0.1:5173/api/automations 2>/dev/null | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).length)'); then
  echo "✓ API open; $n automations"
else
  echo "✗ /api/automations failed (AUTO_ADMIN_TOKEN set?)"; ok=1
fi
grep -q "polling http://localhost:5173" .verify/dev.log 2>/dev/null &&
  echo "✓ executor polling" || { echo "✗ executor not polling (see .verify/dev.log)"; ok=1; }
exit $ok
