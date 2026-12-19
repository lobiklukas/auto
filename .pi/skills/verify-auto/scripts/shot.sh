#!/usr/bin/env bash
# Full-page screenshot of the current agent-browser page into the evidence dir.
#   shot.sh <name> [light|dark]      → .verify/evidence/<name>.png
# Uses the verify-auto agent-browser session (see SKILL.md "Drive").
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
S="${AB_SESSION:-$(agent-browser session id --scope worktree --prefix verify-auto)}"
mkdir -p .verify/evidence
[[ -n "${2:-}" ]] && agent-browser --session "$S" set media "$2" >/dev/null && sleep 0.4
out="$PWD/.verify/evidence/$1.png"
mkdir -p "$(dirname "$out")"
agent-browser --session "$S" screenshot --full -- "$out" >/dev/null
echo "$out"
