# Overview

The home page (`/`) answers "is everything healthy?" for the latest runs. It has five parts:

- **Run stats:** Running now, Queued, Failed (failed + interrupted) and Success rate, over the newest 200 runs.
- **Needs attention:** enabled automations whose last run failed or was interrupted. When the list is empty it
  shows "All clear".
- **Recent runs:** the newest 10.
- **Automations health:** each automation's last status, a strip of its recent runs (each bar links to
  `/runs/<id>`), its success rate and its last run.
- **Sidebar:** every automation with its status dot, and a running count beside "Runs".

## Sub-features

- `ov-stats`: the four stat cells, with links to `/runs?status=running` and `/runs?status=failed`.
- `ov-attention`: the needs-attention list with "View run of X", or "All clear".
- `ov-recent`: the "Recent runs" table with "View all runs".
- `ov-health`: the "Automations health" table with run strips (`[data-strip-status]`).
- `ov-sidebar`: the "Automation list" in the sidebar, with status dots and running badges.

## How to get to it (user POV)

- Open http://127.0.0.1:5173/, or choose "Overview" in the sidebar.

## Driving it with agent-browser

Preconditions: the baseline seed. `flaky-tests` has a failed run and `release-notes` is disabled.

- **Stats.** Run `agent-browser --session $S open http://127.0.0.1:5173/` and `agent-browser --session $S wait --text "Automations health"`. Then run `agent-browser --session $S get text '[aria-label="Run stats"]'`: it shows Running now, Queued, Failed (≥ 1) and Success rate (a %).
- **Attention.** The list "Automations needing attention" holds `flaky-tests` ("Last run failed · …"), and not the disabled `release-notes`, which is marked "Disabled" in the health table. Run `agent-browser --session $S find role link click --name "View run of flaky-tests"`: the URL becomes `/runs/run_…` and `[data-status="failed"]` shows.
- **Health.** Back on `/`, run `agent-browser --session $S get count '[aria-label="Automations health"] [data-strip-status]'`; the count is ≥ 7. Clicking the `flaky-tests` name opens `/automations/aut_…`.
- **Sidebar.** Run `agent-browser --session $S get count '[aria-label="Automation list"] li'`; it returns 7. Fire a long-sync run (see run-detail.md). The "Runs" entry and the `long-sync` entry each show a `1` badge within about 2 s.
- **Proof.** Take `scripts/shot.sh overview` and save `curl -s "localhost:5173/api/runs?limit=200" > .verify/evidence/overview-runs.json`. The stat numbers must match a count over that JSON.

## Gotchas

- The stats read the newest 200 runs and the sidebar reads the newest 50 (the API default), so a quiet automation can show "No runs" on a busy instance.
- The overview polls only while a run is unfinished. A run fired from outside shows up on the next poll or after a reload.
- The seeded live `long-sync` run finishes after 5 minutes. After that, "Running now" reads 0.
