---
name: verify-auto
description: Launch, seed and drive the auto dashboard (Effect UI web app on the alchemy dev stack: D1 + API Worker + Vite + a local executor) in a real browser with agent-browser, and capture screenshot and API evidence. Reach for it to prove a UI or run-lifecycle change end to end, such as automations, run now, live logs, cancel or retry, deliveries and replay, secrets, or the create/edit form. Don't use it for unit-level checks (use `mise run check`).
---

# verify-auto

The user-facing surface is the web dashboard at http://127.0.0.1:5173. The same origin serves the API
(`/api/*`) and the trigger hooks (`/hooks/:id`), and an executor process runs workflows from local folders.
Other surfaces are the CLI (`src/cli`, see the repo's `auto` skill) and the self-hosted server
(`test/selfhost.test.ts`). This skill covers the dashboard.

All scripts live in `.pi/skills/verify-auto/scripts/` and run from any directory inside the repo.
State and evidence go to `.verify/`, which git ignores.

## Launch

```sh
.pi/skills/verify-auto/scripts/launch.sh --fresh   # empty DB (moves .alchemy/local/d1 to .verify/d1-backup-*)
.pi/skills/verify-auto/scripts/launch.sh           # keep the existing local DB
.pi/skills/verify-auto/scripts/seed.sh             # seed through the public API (~30 s)
```

- `launch.sh` runs `mise run dev` (`alchemy dev`) in the background and writes its pid to
  `.verify/dev.pid` and its log to `.verify/dev.log`. Migrations apply on start. It also exports a stable
  `AUTO_SECRET_KEY` from `.verify/secret-key`, so Secrets work. No admin token is set, so the API is open.
- Ready means all of these hold: the log shows `Done: N succeeded`, `GET /api/health` answers, `/` serves
  the UI shell, and the executor logs `polling http://localhost:5173`. `launch.sh` waits for all four and
  exits 0, or prints the log tail and exits 1.
- The ports are fixed: 5173 (UI + API edge), 1337 (API Worker) and 4774 (Effect UI DevTools). **Only one
  instance can run per machine.** `launch.sh` refuses to start when 5173 is taken. Never drive or kill an
  instance you did not start: run `doctor.sh` first.
- The seed is idempotent: it exits early when automations already exist (`--force` adds more). It
  creates:
  - **Secrets:** `GITHUB_TOKEN`, `HOOK_TOKEN`, `SENTRY_CLIENT_SECRET`, `SENTRY_AUTH_TOKEN`.
  - **Automations:**
    - `hello-auto` (examples/hello-auto, env GREETING)
    - `nightly-build`
    - `flaky-tests` (always fails, with stderr)
    - `long-sync` (streams one line/s for 5 min; one run cancelled, one left running)
    - `deploy-preview` (http hook protected by `HOOK_TOKEN`; one refused delivery)
    - `triage-errors` (sentry trigger, one manual run)
    - `release-notes` (disabled; one ignored delivery)
  - **Fixture workflows:** in `.pi/skills/verify-auto/fixtures/`.
- Teardown: see Cleanup.

## Doctor

```sh
.pi/skills/verify-auto/scripts/doctor.sh   # read-only; exit 0 = worth driving
```

It checks four things:

- the pid from `.verify/dev.pid` is alive;
- the 5173 listener belongs to our process tree (alchemy puts its children in their own process groups,
  so the check walks the parent chain with `tree.sh`);
- `/api/health`, the UI shell and an open `/api/automations` answer;
- the executor is polling.

`! 5173 is held by pid N, not by our dev stack` means someone else's instance owns the port. Stop there.

## Drive

Use agent-browser with this worktree's own session. Never use the shared default session:

```sh
S=$(agent-browser session id --scope worktree --prefix verify-auto)
agent-browser --session $S open http://127.0.0.1:5173/
agent-browser --session $S set viewport 1440 900
agent-browser --session $S wait --text "hello-auto"
agent-browser --session $S snapshot -i            # refs for clicks/fills
```

The routes are typed, and filters live in the URL, so deep links work:

| URL                                          | Page                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                          | Overview: group "Run stats" (`[data-stat]` cells), list "Automations needing attention" (or "All clear"), table "Recent runs", table "Automations health"           |
| `/automations`                               | table "Automations" (rows `[data-automation-id]`, search "Search automations")                                                                                      |
| `/automations/<aut_id>`                      | automation detail: h1 name, "Run now: X", "Edit X", the webhook URL + curl, table "Recent runs of X", Configuration / Environment / Secrets                         |
| `/automations/new`, `/automations/<id>/edit` | form "Create automation" / "Edit automation"                                                                                                                        |
| `/runs?automation=&status=`                  | table "Runs", combobox "Filter by automation", group "Filter by status"                                                                                             |
| `/runs/<run_id>`                             | run detail: logs `pre[aria-label=logs]` (lines `span.log-line[data-stream]`), `pre[aria-label=event]`, "Cancel" / "Retry", "Copy run id", "Wrap lines", "Copy logs" |
| `/deliveries[?automation=&delivery=]`        | list "Delivery history", region "Delivery detail", button "Replay"                                                                                                  |
| `/secrets`                                   | list "Secret list", form "Create secret"                                                                                                                            |

The shell is a sidebar: `nav[aria-label=Main]` (Overview, Automations, Runs, Deliveries, Secrets), list
"Automation list" (every automation with its status dot), "Log out" in the footer; Cmd/Ctrl+B collapses
it. The header holds the sidebar toggle and a breadcrumb.

Stable handles (accessible names) to prefer over refs when writing commands:

- Automations table row: `Run now: <name>` (opens a sheet with form `Run <name> now`: "Event (JSON)",
  "Dedupe key", "Queue run"), `More actions for <name>` → menu items `Copy webhook URL of <name>`,
  `Edit <name>`, `Deliveries of <name>`, `Delete <name>` → alert dialog `Confirm delete <name>` / `Keep <name>`.
- Run detail: `Retry` or `Cancel`. Status `[data-status=<status>]`. Run links `[data-run-id=<id>]`; run-strip bars `[data-strip-status]`; trigger chips `[data-trigger=http|sentry]`.
- Feedback: success is a toast in region "Notifications" (each toast a dialog named by its title: "Run queued", "Retry queued", "Deleted X", "Created X"); errors are inline `role=alert`.

Ids for deep links come from the API:

```sh
curl -s localhost:5173/api/automations | bun -e 'for (const a of JSON.parse(await Bun.stdin.text())) console.log(a.id, a.name)'
curl -s "localhost:5173/api/runs?status=failed"     # also: running, succeeded, cancelled; ?automationId=
curl -s localhost:5173/api/deliveries
```

Triggers that a user would fire from a terminal:

```sh
curl -X POST localhost:5173/hooks/<aut_id> -H 'content-type: application/json' -d '{"name":"auto"}'
curl -X POST "localhost:5173/hooks/<deploy-preview id>?token=hook-verify-token" -H 'content-type: application/json' -d '{}'
```

The feature map in `features/` has one journey per feature. Read `features/README.md` and follow the one
you are proving.

## Evidence

```sh
.pi/skills/verify-auto/scripts/shot.sh <name>       # full page → .verify/evidence/<name>.png
```

- Capture the action **and** the resulting state: a screenshot before, the click, a screenshot after.
- Check the side effect through the API too: the run row (`/api/runs/<id>`), its logs
  (`/api/runs/<id>/logs`), the delivery, and the secret's `usedBy`. Save the response next to the
  screenshot (`curl … > .verify/evidence/<name>.json`).
- Exercise the real user path: click the UI, or fire the hook with curl as a user would. Don't call
  executor routes (`/api/executor/*`) to fake progress. The local executor runs real workflows.
- `agent-browser --session $S errors` must be empty after the journey. Console errors count as a failure.
- Proof artifacts stay in `.verify/evidence/`, and cleanup never deletes them.

## Cleanup

```sh
.pi/skills/verify-auto/scripts/cleanup.sh
```

It closes this worktree's browser session, then TERMs the pid in `.verify/dev.pid` and every descendant
(walked with `tree.sh`, never by process name) and KILLs whatever survives 15 s. It reports any port still
held by someone else instead of killing it. It keeps `.verify/evidence/`, `.verify/dev.log`, the secret
key and any D1 backups. To restore the DB that existed before a `--fresh` launch, run cleanup, then
`rm -rf .alchemy/local/d1 && mv .verify/d1-backup-<ts> .alchemy/local/d1`.

## Helpers

| Script                        | Use                                                                 |
| ----------------------------- | ------------------------------------------------------------------- |
| `scripts/launch.sh [--fresh]` | start the dev stack, wait until usable                              |
| `scripts/doctor.sh`           | read-only health and ownership check                                |
| `scripts/seed.sh [--force]`   | seed secrets, automations, runs and deliveries through the API      |
| `scripts/shot.sh <name>`      | full-page screenshot of the session's page into `.verify/evidence/` |
| `scripts/tree.sh <pid>`       | print a pid and its descendants (used by doctor and cleanup)        |
| `scripts/cleanup.sh`          | close the browser session and stop what launch.sh started           |
