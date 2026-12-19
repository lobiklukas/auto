#!/usr/bin/env bash
# Seeds a running auto dev stack through its public API: four secrets, seven
# automations (http, token-protected http, sentry, disabled) and a run history with
# every terminal status, a manual run, ignored/refused deliveries and one live run. Idempotent enough:
# it refuses to seed when automations already exist (pass --force to add anyway).
#
#   .pi/skills/verify-auto/scripts/seed.sh            # BASE=http://127.0.0.1:5173
#   BASE=http://127.0.0.1:5173 .pi/skills/verify-auto/scripts/seed.sh --force
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:5173}"
FIX=".pi/skills/verify-auto/fixtures"
cd "$(git rev-parse --show-toplevel)"

existing=$(curl -fsS "$BASE/api/automations" | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).length)')
if [[ "$existing" != "0" && "${1:-}" != "--force" ]]; then
  echo "seed: $existing automations already exist; pass --force to add more" >&2
  exit 0
fi

create() { # json -> id
  curl -fsS -X POST "$BASE/api/automations" -H 'content-type: application/json' -d "$1" |
    bun -e 'console.log(JSON.parse(await Bun.stdin.text()).id)'
}
trigger() { # id json -> run id (or "null")
  curl -fsS -X POST "$BASE/hooks/$1" -H 'content-type: application/json' -d "$2" |
    bun -e 'const r = JSON.parse(await Bun.stdin.text()); console.log(r.run?.id ?? "null")'
}
wait_status() { # run id, wanted regex, timeout s
  for _ in $(seq 1 "$3"); do
    s=$(curl -fsS "$BASE/api/runs/$1" | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).status)')
    [[ "$s" =~ $2 ]] && { echo "$s"; return 0; }
    sleep 1
  done
  echo "seed: run $1 never reached /$2/ (last: $s)" >&2
  return 1
}

secret() { # name value description
  curl -fsS -X POST "$BASE/api/secrets" -H 'content-type: application/json' \
    -d "{\"name\":\"$1\",\"value\":\"$2\",\"description\":\"$3\"}" >/dev/null
}
# Needs AUTO_SECRET_KEY on the server (launch.sh sets one).
secret GITHUB_TOKEN "ghp_verifyfixture000000000000000000" "Read-only token for private repos"
secret HOOK_TOKEN "hook-verify-token" "Shared token for protected http hooks"
secret SENTRY_CLIENT_SECRET "sentry-client-secret-fixture" "Sentry Internal Integration client secret"
secret SENTRY_AUTH_TOKEN "sntrys_fixture" "Sentry API token (read events)"

hello=$(create '{"name":"hello-auto","repo":"examples/hello-auto","env":[{"key":"GREETING","value":"hola"}]}')
build=$(create "{\"name\":\"nightly-build\",\"repo\":\"$FIX/nightly-build\",\"ref\":\"main\",\"concurrency\":2,\"maxAttempts\":3,\"dedupe\":\"none\",\"env\":[{\"key\":\"NODE_ENV\",\"value\":\"production\"},{\"key\":\"TARGET\",\"value\":\"cloudflare\"}]}")
flaky=$(create "{\"name\":\"flaky-tests\",\"repo\":\"$FIX/flaky-tests\",\"maxAttempts\":2,\"dedupe\":\"none\"}")
sync=$(create "{\"name\":\"long-sync\",\"repo\":\"$FIX/long-sync\",\"dedupe\":\"none\",\"env\":[{\"key\":\"SYNC_SECONDS\",\"value\":\"300\"}]}")
notes=$(create '{"name":"release-notes","repo":"https://github.com/lobiklukas/auto.git","ref":"v0.1.0","enabled":false,"secrets":[{"secret":"GITHUB_TOKEN"}]}')
deploy=$(create "{\"name\":\"deploy-preview\",\"repo\":\"$FIX/nightly-build\",\"trigger\":{\"kind\":\"http\",\"tokenSecret\":\"HOOK_TOKEN\"},\"secrets\":[{\"secret\":\"GITHUB_TOKEN\",\"env\":\"GH_TOKEN\"}],\"env\":[{\"key\":\"TARGET\",\"value\":\"preview\"}]}")
triage=$(create "{\"name\":\"triage-errors\",\"repo\":\"examples/hello-auto\",\"trigger\":{\"kind\":\"sentry\",\"clientSecret\":\"SENTRY_CLIENT_SECRET\",\"authToken\":\"SENTRY_AUTH_TOKEN\",\"filters\":{\"on\":[\"created\",\"regression\"],\"environments\":[\"production\"],\"levels\":[\"error\",\"fatal\"]}}}")

r1=$(trigger "$hello" '{"name":"auto"}')
trigger "$notes" '{"tag":"v0.1.0"}' >/dev/null # ignored: the automation is disabled
curl -s -o /dev/null -X POST "$BASE/hooks/$deploy" -H 'content-type: application/json' -d '{"pr":7}' || true # refused: no token
rd=$(curl -fsS -X POST "$BASE/hooks/$deploy?token=hook-verify-token" -H 'content-type: application/json' -d '{"pr":7,"sha":"e678c66"}' |
  bun -e 'console.log(JSON.parse(await Bun.stdin.text()).run?.id ?? "null")')
rm=$(curl -fsS -X POST "$BASE/api/automations/$triage/runs" -H 'content-type: application/json' \
  -d '{"event":{"name":"triage","issue":{"id":"4521","title":"TypeError: cannot read properties of undefined"}}}' |
  bun -e 'console.log(JSON.parse(await Bun.stdin.text()).run?.id ?? "null")')
r2=$(trigger "$build" '{"commit":"98d6c21","branch":"main"}')
r3=$(trigger "$flaky" '{"pr":42}')
wait_status "$r1" 'succeeded' 60 >/dev/null
r4=$(trigger "$hello" '{"name":"lukas"}')
wait_status "$r2" 'succeeded' 60 >/dev/null
wait_status "$r3" 'failed' 60 >/dev/null
wait_status "$r4" 'succeeded' 60 >/dev/null
wait_status "$rd" 'succeeded' 60 >/dev/null
wait_status "$rm" 'succeeded' 60 >/dev/null

# A cancelled run: start the long sync, cancel it once it streams.
r5=$(trigger "$sync" '{"source":"crm"}')
wait_status "$r5" 'running' 60 >/dev/null
sleep 3
curl -fsS -X POST "$BASE/api/runs/$r5/cancel" >/dev/null
wait_status "$r5" 'cancelled' 30 >/dev/null

# The live run, left running (about 5 minutes) so the UI shows a streaming log.
r6=$(trigger "$sync" '{"source":"billing"}')
wait_status "$r6" 'running' 60 >/dev/null

cat <<EOF
seed: done
  hello-auto     $hello  runs $r1 $r4 (succeeded)
  nightly-build  $build  run  $r2 (succeeded)
  flaky-tests    $flaky  run  $r3 (failed)
  long-sync      $sync  runs $r5 (cancelled) $r6 (running)
  deploy-preview $deploy  run  $rd (succeeded; token-protected hook, one refused delivery)
  triage-errors  $triage  run  $rm (succeeded; sentry trigger, manual run)
  release-notes  $notes  (disabled; one ignored delivery)
  secrets        GITHUB_TOKEN HOOK_TOKEN SENTRY_CLIENT_SECRET SENTRY_AUTH_TOKEN
EOF
