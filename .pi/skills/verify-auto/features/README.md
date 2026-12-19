# auto dashboard verification map

This directory is the maintained source for verifying the dashboard's user-facing behaviour. Read this
index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- The stack was started by `scripts/launch.sh` and `scripts/doctor.sh` exits 0.
- `scripts/seed.sh` ran on an empty DB (`launch.sh --fresh`), so the seven seeded automations and four
  secrets exist (see SKILL.md, Launch).
- `S=$(agent-browser session id --scope worktree --prefix verify-auto)`, and every browser command
  passes `--session $S`. The viewport is 1440×900 unless a step says otherwise.
- Never drive an instance this run did not start.

## Driving conventions

- Prefer roles and accessible names: `agent-browser --session $S find role button click --name "Run now: hello-auto" --exact`.
  Use `snapshot -i` refs only for one-off clicks.
- Deep-link with URLs (the selection and filters are in the search params) rather than clicking through.
- Read ids from the API (`curl -s localhost:5173/api/...`). Never guess them.
- Mutations stay on the seeded fixtures or on automations and secrets the journey itself creates. Delete
  what you created at the end, and keep the evidence.

## Proof and skip reporting

- Capture the action and the resulting state: `scripts/shot.sh <feature>-<step>` before and after.
- Confirm every mutation through a second, read-only view: an API GET, saved as `.verify/evidence/<feature>-<step>.json`.
- `agent-browser --session $S errors` is empty at the end of each journey.
- Report an unreachable path with the attempted command and the unmet precondition. Never report a
  skipped entry point as verified through another one.

## Feature entry contract

Each feature file has an H1, one paragraph of user-visible behaviour, then exactly these H2s in order:
`Sub-features`, `How to get to it (user POV)`, `Driving it with agent-browser`, `Gotchas`.

## Features

- [Automations overview](./automations-overview.md): the list, the run strips, the filter, copy webhook, delete.
- [Run now and run detail](./run-detail.md): manual runs, live logs, cancel, retry, hook-fired runs.
- [Automation form](./automation-form.md): create and edit, env vars, secret bindings, http token and Sentry trigger.
- [Deliveries](./deliveries.md): the hook request log, refused and ignored deliveries, replay.
- [Secrets](./secrets.md): create, rotate, describe, delete with the in-use guard.
