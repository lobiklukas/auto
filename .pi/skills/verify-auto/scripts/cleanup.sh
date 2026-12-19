#!/usr/bin/env bash
# Stops what launch.sh started (its pid and descendants only) and closes the
# verify-auto browser session. Keeps .verify/evidence/ and .verify/dev.log.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
S="${AB_SESSION:-$(agent-browser session id --scope worktree --prefix verify-auto)}"
agent-browser --session "$S" close >/dev/null 2>&1 && echo "cleanup: closed browser session $S"
pid=$(cat .verify/dev.pid 2>/dev/null || echo "")
if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
  # alchemy/mise children sit in their own process groups: kill the descendant tree we started.
  pids=$(.pi/skills/verify-auto/scripts/tree.sh "$pid")
  kill -TERM $pids 2>/dev/null
  for _ in $(seq 1 15); do
    alive=$(for p in $pids; do kill -0 "$p" 2>/dev/null && echo "$p"; done)
    [[ -z "$alive" ]] && break
    sleep 1
  done
  [[ -n "${alive:-}" ]] && kill -KILL $alive 2>/dev/null
  echo "cleanup: stopped dev stack pid $pid and $(($(wc -w <<<"$pids") - 1)) descendants"
fi
rm -f .verify/dev.pid
for port in 5173 1337 4774; do
  holder=$(lsof -nP -iTCP:$port -sTCP:LISTEN -t 2>/dev/null | head -1)
  [[ -n "$holder" ]] && echo "cleanup: port $port still held by pid $holder ($(ps -o command= -p "$holder" | cut -c1-80)) — not ours to kill, check it"
done
echo "cleanup: evidence kept in .verify/evidence/"
