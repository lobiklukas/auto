# Plan: Sentry → reproduce → fix → draft PR, on auto, on the GCP VM

Status: draft for review. Nothing is built yet.

## Decisions (2026-12-18)

- **Ingress**: Caddy in a container on the VM, 443 + 80, automatic Let's Encrypt on `35-210-199-209.sslip.io` (or a
  real DNS name later). The instance already has the `http-server`/`https-server` tags, so no firewall change is
  needed. System Caddy, Hermes and Foreman are removed (the docker group gives root, and the VM is disposable). Only
  `/hooks/*` is public; the UI and API need auth.
- **Model**: Anthropic (Opus for fix, Sonnet for reproduce and review). The key is an auto secret.
- **Capacity**: keep n2-highmem-4 (4 vCPU / 32 GB). Clean the disk. Global concurrency 2; per-run app stacks are
  small, only the services the app needs.
- **Workflow**: `synergy/.auto/sentry-fix/` on `MOB-00000-new-pat`. PRs go to `MOB-00000-new-pat`, on branch
  `MOB-00000-sentry-<shortId>`.
- **Trigger filters are configuration**, not code: projects, environments, branch tag, release, level, handled,
  first-seen vs. regression, min events.
- **Sentry tooling**: Sentry CLI v4 (`sentry issue view|events|tags|explain`, `sentry api`) in the runner image,
  authenticated with `SENTRY_AUTH_TOKEN`. Org `perfecto`, projects `pat-*` (+ `simo`, `simo-backend`), environments
  `ci` and `ci-v2`. Events carry `environment`, `release` = commit SHA, and the tags `branch` and `service`.

## Goal

A new Sentry issue for Synergy fires a webhook. auto starts one run for that issue. The run:

1. reads the issue and its latest event from Sentry,
2. writes a test that reproduces the bug and checks that the test fails for the reported reason,
3. fixes the code and checks that the test now passes and the workspace's checks still pass,
4. opens a draft PR against Synergy that links the Sentry issue and explains the cause, the reproduction and the fix,
5. comments the PR link back on the Sentry issue.

Several issues can arrive at once and are processed in parallel. A run that needs the app running gets its own isolated
stack. The run is durable: if the process, the container or the VM restarts, it continues from its last checkpoint and
does not start over.

## What exists today

**auto** (`/opt/dev/auto`, `lobiklukas/auto`, 1 commit, POC):

- The automation CRUD, the `POST /hooks/:id` trigger, and runs stored in D1.
- It runs only under `alchemy dev` (workerd + D1 simulator + Vite + a Bun executor child process).
- `POST /run` on the executor is **synchronous**: the Worker waits for the whole workflow. The longest timeout is 1 h.
- A run is `running | succeeded | failed`. Output is buffered and stored only at the end.
- A git repo is cloned `--depth 1` into a temp dir, which is deleted afterwards. Nothing is cached.
- `runtime: "container" | "sandbox"` is declared but ignored: everything runs as a host process.
- No queue, concurrency limit, dedupe, cancel, resume, secrets, webhook signature check or API auth.

**pi-durable** (`@earendil-works/pi-durable` 1.10, experimental): a Harness over SQLite storage. Conversations, model
turns, tool calls and custom `defineTask` state machines are committed before they show, and `resume()` continues
unfinished work after a crash. It also provides coding tools (`read/write/edit/bash`), `NodeExecutionEnv`, child tasks,
parallel children, `afterRun`/`onYield` hooks (gates and reviewers) and signals.

**VM** `lobiklukas@35.210.199.209` (`correlation-test`, europe-west1, project `esd-blazect-svcs-prd`): Debian 12, 4 vCPU,
31 GB RAM, **197 GB disk, 100 % full**. User is in `docker` (root-equivalent); `sudo` needs a password. Old Hermes and
Foreman services, a system Caddy on :80 and ~10 stale `eve-sandbox` containers are running. `gh` is logged in as
`lobiklukas`. No Bun, mise or pi. Everything on it may be removed.

**Synergy**: default branch `develop`. Yarn 4, `nodeLinker: node-modules`, global cache off, a private `@blazemeter`
scope that needs `GITHUB_TOKEN`. Sentry is used by context-manager, orchestrator, iam, configuration, integration,
test-data, analytics and ui (`SERVICE_NAME` tag per service). Local infra is `docker-compose.yml` (Postgres, Keycloak,
Redis, MinIO, Pub/Sub emulator, ClickHouse).

## Architecture

```text
Sentry ──HTTPS──▶ Caddy :443 (container) ──▶ auto-server (container on the VM)
                                         │  verify signature, normalize, dedupe by issue id
                                         │  enqueue Run (queued)
                                         ▼
                                     scheduler ── global + per-automation concurrency
                                         │
                                         ▼  one per run
                              DockerRuntime: run container (auto-runner-synergy image)
                                ├─ /work      git worktree of Synergy (from a shared bare mirror)
                                ├─ /state     per-run volume: pi-durable SQLite, logs, artifacts
                                ├─ caches     shared yarn cache, mirror (read-mostly)
                                └─ docker.sock → per-run compose project when the app must run
                                         │
                                         ▼
                           .auto/sentry-fix/workflow.ts  (pi-durable Harness on /state/harness.sqlite)
```

auto stays the orchestrator (trigger, queue, isolation, lifecycle, logs, resume). The workflow owns the agent logic and
is durable on its own through pi-durable. The contract between them stays the process contract: event in through
`AUTO_EVENT`, logs out on stdout/stderr, result as the exit code. Three variables are added: `AUTO_STATE_DIR`,
`AUTO_ATTEMPT` and `AUTO_PORT_BASE`.

## Part A: auto changes (PRs to `lobiklukas/auto`)

Every change keeps the current boundaries (domain → core → api, adapters in `src/platform/`, Effect Schema at every edge,
`mise run check` green). One stacked PR per item.

### A1. Asynchronous runs with a lifecycle

- `RunStatus`: `queued | running | succeeded | failed | cancelled | interrupted`. Add `attempt`, `dedupeKey`,
  `queuedAt`, `startedAt?` and `finishedAt?`.
- The trigger returns `202` with the queued run and no longer waits for the workflow.
- `Executor` becomes `start(run) → handle`, with events (`started`, `log chunk`, `finished`) reported back. The core
  `Runs` service records the transitions.
- Logs are appended in chunks (a `run_logs` table) and readable while the run is going, `GET /api/runs/:id/logs?after=`.
- `POST /api/runs/:id/cancel`.
- `timeout` up to 12 h. The default stays 60 s.

### A2. Scheduler: queue, concurrency, dedupe

- `auto.config.ts` gets `concurrency?: { max: number }` and the server gets a global `AUTO_MAX_CONCURRENT_RUNS`.
  Queued runs start in FIFO order when a slot frees up.
- A trigger may give a `dedupeKey` (the Sentry adapter uses `sentry:<issueId>`). A new trigger with the key of a
  `queued` or `running` run returns that run. Policy for a finished run with the same key: configurable, by default skip
  when it succeeded and allow a retry when it failed.
- Each run gets a unique port block (`AUTO_PORT_BASE`, for example 20 000 + slot × 100), so parallel app stacks never
  collide.

### A3. Durable runs: state volume and resume

- Each run has a persistent state dir (`AUTO_STATE_DIR`), a host directory or Docker volume that is kept for N days
  after the run ends.
- When the server starts, a run that is still `running` but whose process or container is gone is restarted with the
  same run id, the same state dir and `AUTO_ATTEMPT+1`, up to `maxAttempts`, and is otherwise marked `interrupted`.
  pi-durable in the workflow picks up from its last commit.
- The executor keeps its own record (run → container id) so that it can reattach to a container that is still running
  after its own restart, instead of starting a second one.

As built, the executor keeps no record and never reattaches: a container lives only as long as the attempt that
started it. A worker removes, at start and every hour, the containers of runs it no longer holds (labels `auto.run`
and `auto.worker`); the server requeues a run whose lease expired, and its next attempt resumes from
`AUTO_STATE_DIR` and the kept checkout. Reattaching would need the worker to recover an exec stream it lost, for no
gain over a resume the workflow has to support anyway.

### A4. Self-hosted platform adapter (`src/platform/bun/`)

- A Bun HTTP server that serves the same `src/api.ts` routes and the built UI. The D1 stores' SQL runs on a SQLite file
  through `node:sqlite` (built into Bun, and into Node for the tests), with the same `migrations/` applied at boot.
  The executor runs as its own process (the compose `worker` service), as on Cloudflare.
- Cloudflare stays as it is: the core does not change, only a second platform is added beside it.
- `Dockerfile` + `deploy/vm/compose.yml` (server, worker, caddy) + a systemd-free setup (`restart: unless-stopped`).

### A5. Runtime adapters

- `RuntimeAdapter` contract: `prepare(workspace) → start(cmd, env) → stream → wait/kill → cleanup`.
- `process` (the current behaviour, for local dev).
- `docker` (implements `runtime: "container"`): one container per run from the image named in the config
  (`image: "…"` or `dockerfile: ".auto/sentry-fix/Dockerfile"`, built and cached by content hash). It takes the
  workspace and state mounts, cache mounts, `--cpus`/`--memory` limits from the config, and an opt-in
  `docker: true` (mounts the socket for compose and testcontainers, labelled with the run id so that cleanup removes
  everything the run started).
- Workspace provider: one shared bare mirror per repo URL (`git fetch`, under a lock), then `git worktree add` per run.
  This replaces `clone --depth 1` + delete. Worktrees are pruned with the state dir.

As built, a run's checkout is a `git clone --shared` of the mirror instead of a `git worktree`: it borrows the
mirror's objects but has its own refs, config and hooks, with `origin` set to the repository URL. With worktrees, a
workflow's `git checkout main` made every later fetch into the mirror fail, a fetch pruned a branch the workflow had
made, and a container that could write the mirror (a worktree's git dir lives in it) could plant config or hooks that
the worker's own git then ran on the host. The mirror is now mounted read-only and never garbage-collected. For the
same reason a run's `auto.config` is loaded on its first attempt only and kept outside every mount.

### A6. Trigger adapters and secrets

- `Automation.trigger`: `{ kind: "http" }` | `{ kind: "sentry", clientSecretRef, resources, actions }`.
- Sentry adapter: checks `Sentry-Hook-Signature` (HMAC-SHA256 of the raw body) against the client secret, records a
  **delivery** and answers `202` within 1 s (Sentry's limit). The delivery is evaluated asynchronously:
  - It accepts `issue.created`, plus `issue.unresolved` (regression) when that is configured.
  - It reads the issue's latest event through the Sentry API (`environment`, `release`, tags) and applies the
    trigger's filters:
    ```jsonc
    { "projects": ["pat-*"], "environments": ["ci-v2"], "tags": { "branch": ["MOB-00000-new-pat"] },
      "levels": ["error", "fatal"], "unhandledOnly": false, "minEvents": 1, "on": ["created", "regression"] }
    ```
  - It then enqueues a run with the normalized event
    `{ source: "sentry", issueId, shortId, project, url, environment, release, tags, culprit, title }` and
    `dedupeKey = sentry:<issueId>`, or marks the delivery `ignored` with a reason.
  - Deliveries can be listed in the UI (accepted, ignored and why, failed signature), so a filter can be debugged
    without guessing. A delivery can be replayed from the UI or the API for testing.
- **Secrets are a first-class, shared resource**, not part of one automation:
  - `Secret { id, name, description, createdAt, updatedAt, lastUsedAt }`. The value is encrypted at rest with
    `AUTO_SECRET_KEY` (AES-GCM) and is never returned by the API, the CLI or the UI. It can only be replaced (rotated).
  - An automation **selects** secrets: `secretBindings: [{ secretId, env? }]`, where `env` defaults to the secret's
    name. One secret (for example `GH_TOKEN` or `ANTHROPIC_API_KEY`) is reused by any number of automations.
  - The executor resolves the bindings when a run starts, so a rotation applies to the next run. Values are injected
    into the run's env only, and their exact strings are masked as `***` in stored logs.
  - UI: a **Secrets** page (create, rotate, delete, "used by" list; delete is blocked while one is bound) and a
    multi-select of secrets in the automation form. Plain, non-secret env stays as it is.
  - CLI: `auto secrets set NAME` (value from stdin), `auto secrets list`, and in the automation spec
    `"secrets": ["GH_TOKEN", { "name": "ANTHROPIC_API_KEY", "env": "ANTHROPIC_API_KEY" }]`.
  - For testing, `GH_TOKEN` comes from `gh auth token`. `ANTHROPIC_API_KEY` is added later through the UI.
- The API and UI need an admin token (`AUTO_ADMIN_TOKEN`). `/hooks/*` stays public and is protected by each trigger's
  own verification.

### A7. SDK (opt-in, small)

- `@auto/sdk/run`: `runContext()` decodes the `AUTO_*` variables, `event` and `stateDir` into a typed object.
- `@auto/sdk/durable`: `openRunHarness({ models, registry })` opens pi-durable on `$AUTO_STATE_DIR/harness.sqlite`
  with `requestId = AUTO_RUN_ID`, so that a resumed attempt finds its own task instead of creating a second one.
  This is the "durable steps later" note in the README.

### A8. `auto` CLI for agents (and people)

A CLI over the HTTP API, so that a coding agent can set up, test and debug workflows without the UI. The
output is stable JSON with `--json` (the default when stdout is not a TTY), and exit codes mean the same thing in every
command. Every command does one thing and is idempotent where it can be.

- `auto login --url <server> --token <admin>`: a config file per profile (`~/.config/auto/config.json`, or `AUTO_URL` and
  `AUTO_TOKEN`).
- `auto init <dir> [--template sentry-fix|http]`: scaffolds `.auto/<name>/auto.config.ts` + `workflow.ts`.
- `auto validate <dir>`: loads and decodes `auto.config.ts` exactly as the executor does, and checks the image or
  Dockerfile, the timeout and the trigger filter schema. It does not run anything.
- `auto run <dir> --event <file|->`: runs the workflow locally with the same env contract (`process` runtime, or
  `--docker`). This is the loop an agent uses while writing a workflow.
- `auto automations create|update|list|get|delete`: `create` and `update` take a spec file (`--from auto.automation.json`)
  with repo, ref, autoDir, env, secrets (by reference), trigger kind and filters. `apply` upserts by name, so an agent
  can rerun it.
- `auto secrets set|list|delete NAME` (shared, the value comes from stdin and is never printed back), and
  `auto automations secrets <automation> --add NAME --remove NAME` to change which secrets an automation receives.
- `auto trigger <automation> --event <file>`: fires the hook. With `--sentry`, it signs the body as Sentry does, so
  that the whole adapter path is tested.
- `auto deliveries list|get|replay <automation>`: what came in, accepted or ignored and why.
- `auto runs list|get|logs [-f]|cancel|wait <run>`: `wait` exits with the run's outcome, for scripts and CI.
- A skill, `skills/auto/SKILL.md` (and `AGENTS.md` pointers), that teaches an agent the loop: `init` → `validate` →
  `run` locally → `automations apply` → `trigger` (or `deliveries replay`) → `runs logs -f`.

It lives in `packages/cli` (Bun, Effect CLI, the client generated from the same `HttpApi` definition as the server),
so it can never drift from the API. It is tested with e2e tests against the self-hosted server: create, trigger,
wait, logs, a signed Sentry delivery that is accepted, one that is ignored by a filter, and one with a bad
signature.

As built (`src/cli/`), it differs from the above in six ways: automations have `apply` (create or update
by name) and no separate `create`/`update`; `run` has no `--docker` (the executor runs `process` only);
`validate` checks the config, not trigger filters (they are validated when the spec is applied); `trigger`
takes `--secret-env VAR` instead of `--sentry`, and the automation's trigger decides what `$VAR` is (an
`http` trigger's token, or the Sentry client secret that signs the body); the skill
is `.pi/skills/auto/SKILL.md`; and the client (`src/client/AutoClient.ts`) is written by hand over the
domain Schemas and `routes.ts`, shared with the UI, not generated from an `HttpApi`.

Registration on the VM is done **with the CLI**: the `sentry-fix` automation is created with
`auto automations apply -f deploy/vm/automations/sentry-fix.json`, and its secrets with `auto secrets set`. This both
registers the automation and tests the CLI on the real deployment.

## Part B: the workflow (`synergy/.auto/sentry-fix/`, PR to Synergy)

### Files

```text
.auto/sentry-fix/
  auto.config.ts   runtime: "container", dockerfile, timeout: "3h", concurrency, docker: true
  Dockerfile       node 24 + corepack yarn 4 + bun + git + gh + docker cli + playwright deps
  workflow.ts      opens the Harness, starts or resumes the SentryFix task, maps the outcome to an exit code
  task.ts          defineTask SentryFix: phases below
  tools/           sentry.ts, tests.ts, app.ts (app_up/app_down/app_logs), git.ts
  prompts/         reproduce.md, fix.md, review.md, pr.md
  service-map.ts   Sentry service tag/project → apps/<name>, test runner, commands
```

### The SentryFix task (each phase is a durable checkpoint)

| Phase       | Kind          | What it does                                                                                                                                  | Gate to leave it                                                                                         |
| ----------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `triage`    | deterministic | `sentry issue view/events/tags` (stack, tags, release SHA, breadcrumbs, Seer `explain` as a hint), map project → app (`pat-cm` → context-manager, …), skip if an open PR already names the issue | An app could be mapped; no duplicate PR                                   |
| `prepare`   | deterministic | Worktree on `MOB-00000-new-pat` HEAD (base configurable), `yarn install`, `yarn contract:build` when needed                                 | install ok                                                                                               |
| `reproduce` | agent         | Coding tools + `sentry_*` + `run_tests` + optional `app_up`. Writes a test and names the file and the expected failure                          | **Our** run of that test fails, and the failure matches the Sentry error (type/message/frame)          |
| `fix`       | agent         | Same conversation. Edits source only (a `beforeTool` hook blocks edits to the repro test)                                                    | Repro test passes; the workspace's typecheck, lint and affected tests pass                               |
| `review`    | agent         | Separate reviewer conversation with a different model: diff vs. Sentry evidence, test quality, scope                                         | Approve, or send back to `fix` with notes (max 2 rounds)                                                 |
| `publish`   | deterministic | Branch `MOB-00000-sentry-<shortId>`, commit `MOB-00000: <title>`, push, `gh pr create --draft` (template below), comment the PR on the Sentry issue | PR URL stored                                                                                 |

If the bug does not reproduce on HEAD but does on the event's `release` SHA, the run ends `already-fixed`: it comments
the fixing range on Sentry and opens no PR.

The gates are code, not the model's word. An agent phase that fails its gate goes back to the same conversation with the
failure output, up to N attempts. After that the run ends `failed` with a report, and the workspace can be kept for a
person to look at.

PR body: Sentry link and short id, the error and where it happens, the root cause, how it was reproduced (the test, and
its failing output before the fix), the fix, the checks that ran, and `Fixes <SENTRY-SHORT-ID>` so that Sentry resolves
the issue when the PR is merged.

### Parallelism

1. **Across issues**: one auto run per webhook, each in its own container, worktree, state volume, port block and
   compose project (`auto-<runId>`). The global limit sets how many run at once, and the rest queue. Dedupe by issue id
   stops a burst of the same issue from starting duplicates.
2. **Inside a run**:
   - `reproduce` can start 2 hypotheses as parallel child conversations (pi-durable `executeTool(..., { wait: false })` +
     park with `policy: "any"`), for example a unit-level test and an e2e-level test. The first one to pass the red gate
     wins and the other is aborted.
   - The `fix` gate runs typecheck, lint and tests as parallel processes.
   - `review` runs while the full test suite is still running.
3. **Running app**: `app_up(services)` starts only what the affected app needs, under `docker compose -p auto-<runId>`,
   on the run's port block with generated env. `app_down` and run cleanup remove it. Heavy shared infra (Keycloak) can
   be one shared instance with per-run realms or users, if per-run stacks prove too heavy.

Capacity: n2-highmem-4 is kept, so the global limit is 2. Per-run CPU and memory limits (`--cpus 2 --memory 12g`) keep
one run from starving the other. A shared, read-mostly yarn cache plus `node_modules` seeded from a warm copy of the
mirror's base keep `prepare` short. The limit is one number in auto, so resizing later needs no code change.

## Part C: the VM

1. Clean up: stop Hermes/Foreman/eve containers, `docker system prune -a`, remove old repos and logs.
2. Install Docker compose v2 (if missing). Everything else runs in containers: auto-server, cloudflared, runner images.
3. `/srv/auto/{data,state,mirrors,cache}` as volumes. Back up `data/auto.sqlite` to GCS daily (optional).
4. Ingress: Caddy container on 80/443 (the tags `http-server`/`https-server` are already open) with Let's Encrypt on
   `35-210-199-209.sslip.io`. `/hooks/*` → auto (protected by the Sentry signature). Everything else → auto behind
   `AUTO_ADMIN_TOKEN` (cookie login), plus Caddy `basic_auth` as a second layer. Note: the VM is in the prod project
   `esd-blazect-svcs-prd`, so nothing else on it is exposed.
5. Secrets on the VM: `AUTO_ADMIN_TOKEN`, `AUTO_SECRET_KEY`, the basic-auth hash. Everything else is a shared auto
   secret, created once and selected per automation: `SENTRY_AUTH_TOKEN`, `SENTRY_CLIENT_SECRET` (used by the trigger),
   `GH_TOKEN` (for testing: `gh auth token`; later fine-grained, Synergy contents + PRs), `GITHUB_TOKEN`
   (packages:read for `@blazemeter`) and `ANTHROPIC_API_KEY` (added later through the UI).
6. Sentry: an Internal Integration "auto" with webhook URL = the auto trigger URL, `issue` webhooks on, permissions
   Issue & Event: read/write (write to comment back), alert rules optional (limit to some projects or levels).

## Delivery order

1. VM cleanup and base (C1 to C3). Quick, and it unblocks everything else.
2. auto A1 → A2 → A4 → A5 → A3 → A6 → A7 → A8 as stacked PRs, each with tests. Subagents implement independent PRs (A4,
   A6 and A8 can run alongside A5 once A1 and A2 settle the API).
3. Deploy auto on the VM. Register `hello-auto` **with the CLI**, trigger it, and wait for it. Then a `docker` runtime
   smoke test, also through the CLI.
4. Workflow B with a **replay fixture**: a stored Sentry webhook and event for a seeded bug on a throwaway branch, run end
   to end without Sentry.
5. Connect the real Sentry integration (C4 to C6). Start with one project and `issue.created` only, then widen.

## Risks

- pi-durable is experimental, and its API changes between releases: pin the exact version.
- Sentry fires for issues that cannot be fixed in code (infra, third-party, flaky). Triage must stop early and cheaply,
  with a filter on level, project and `handled: false`, and a "not reproducible → no PR, comment on Sentry" outcome.
- Cost: a cap on tokens and turns per run (`maxTurns`, pi-durable usage docs), with a stop when it is exceeded.
- The agent runs `bash` in a container that has the Docker socket. That is root on the VM, which is acceptable only
  because the VM is disposable and single-purpose. Keep `docker: true` opt-in and the GH token narrow.
