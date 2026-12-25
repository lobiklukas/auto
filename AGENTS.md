# auto — agent notes

Read `README.md` and `docs/` first. This is the `auto` automation orchestrator (rebuilt from the old
`factory` repo on branch `auto-poc`).

## Boundaries

- `src/domain/` holds Effect Schemas and branded ids. No I/O, no platform imports.
- `src/core/` holds application services and storage/executor **contracts** plus in-memory adapters for
  tests. It must not import Cloudflare/Alchemy or Node/Bun-only APIs.
- `src/api.ts` merges the portable HTTP routes in `src/http/` (`effect/http` HttpRouter layers, one module per
  resource; `src/http/respond.ts` maps typed errors to statuses). They require the core services and
  `ApiAuth` and `SignIn`; the platform or a test provides them. `userRoute` lets every member in: a handler that
  only some roles may use passes `CurrentViewer` to its core service, which checks it.
- `src/platform/` holds adapters; platform imports domain/core, never the reverse.
  - `d1/`: the store SQL, written once against D1's statement API (`D1Client`), plus the `node:sqlite`
    driver and boot migrations. Both hosts use it; do not fork the SQL per platform.
  - `cloudflare/`: the Alchemy stack, the API Worker and the Website edge. Alchemy/Cloudflare imports
    stay here (and in `alchemy.run.ts` and `test/stack.test.ts`).
  - `bun/`: the self-hosted server (`main.ts`). Only `main.ts` imports `@effect/platform-bun`; the rest
    takes an `HttpServer` and platform services so tests run it on Node.
  - `signIn/`: user sign-in with Better Auth, shared by both hosts. Only it (and the SQLite dialect in
    `bun/server.ts`) imports Better Auth; the routes use the `SignIn` service (`src/http/signIn.ts`).
  - `serverConfig.ts`: the settings both hosts share.
- `deploy/vm/` is the single-VM deployment (compose, Caddy, runbook) of the root `Dockerfile`.
- `src/executor/` is the executor worker (a `Command.Dev` resource under `alchemy dev`, `mise run worker`
  or the compose `worker` service). It pulls runs over the executor protocol and runs each workflow as a
  normal program (`executeRun`). It imports domain and routes only, never the API, core services or
  platform code.
- `src/client/` is the typed API client (`AutoClient`, over `effect/http` `HttpClient`, decoding with the
  domain schemas). The UI and the CLI both use it; add an endpoint here, not a second client.
- `src/cli/` is the `auto` CLI. It reaches the server through `src/client/` only, and runs workflows
  locally through the executor's modules (`src/cli/localRun.ts`). It may import pure core modules
  (`automationRules`, `ids`, `time`, `triggers/sentrySignature`), never services or platform code; its
  test support (`src/cli/testing.ts`) is the exception, serving the API in process from `core/testing.ts`
  and `http/testing.ts`.
- `src/ui/` is the Effect UI app; it talks to the API over HTTP only. See `src/ui/AGENTS.md` when present
  and `node_modules/effect/ai-docs/src/90_ui/`.
- `packages/sandbox*` is a kept runtime seam from the old repo; it is not wired into the executor yet.

## Using auto

To set up, run or debug a workflow or automation, use the `auto` CLI: `.pi/skills/auto/SKILL.md`.

## Effect rules

- Import core modules from the `effect` barrel (`import { Effect, Layer, Schema } from "effect"`); import
  sub-packages by path (`effect/http/HttpRouter`, `effect/ui`, `effect/cli`, `effect/process`, `effect/testing`).
- Decode untrusted input (HTTP bodies, config files, responses, storage rows) with Schema.
- Model expected failures with `Schema.TaggedError`; map them to HTTP responses in `src/http/respond.ts`.
- Services describe capabilities; layers build implementations. Read configuration at the edges.
- Keep `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` clean. No `as` casts, no `any`, no
  non-null assertions (lint enforces it); decode with Schema or use `satisfies`.
- Run `mise run check` before finishing. Run `mise run test:e2e` for UI changes. Never deploy or destroy
  without approval.

## Runtime contract

The source of truth is `docs/plans/contract.md`; change it there first. In short:

- Automation: `{ id, name, repo, ref, autoDir, env: {key,value}[], secrets: {secret,env?}[], trigger,
  notify: { secret, on: ("failed"|"interrupted")[] } | null, concurrency, maxAttempts, dedupe, enabled,
  createdAt, updatedAt }`. `repo` is a local directory path (relative to the worker's cwd) or a git URL.
  `notify` names one secret holding an http(s) webhook URL (e.g. a Slack incoming webhook); `on` lists at
  least one outcome and defaults to both.
- Workflow config: `.auto/auto.config.ts` → `{ runtime: "process"|"container"|"sandbox", setup?, run,
  timeout? (max 12h), image?, dockerfile?, resources?, docker?, cache? }`. The executor runs `process` (host
  shell) and `container` (one Docker container per attempt, `docker exec` steps, env via a `0600` env file,
  workspace/state/mirror mounted at their host paths, cleanup by the `auto.run` label and compose projects
  named `auto-<runId>*`); `sandbox` is refused.
- Workspaces: a local path runs in place; a git URL gets a checkout (kept across attempts) that is a
  `clone --shared` of a bare mirror under `AUTO_MIRRORS_DIR` (read-only in containers), with `origin` the
  repo URL; a `GIT_TOKEN`/`GH_TOKEN` secret authenticates https fetches per command and is never stored.
  A run's `auto.config` is loaded once and kept for its resumed attempts. Run dirs are pruned
  `AUTO_STATE_RETENTION` after the run.
- Trigger endpoint: `POST /hooks/:automationId` with any JSON body → `202 { delivery, run }`; the run is
  `queued` and never awaited.
- Schedule trigger: `{ kind: "schedule", cron, timezone? }` (IANA timezone, default UTC) fires the latest due
  slot per tick (every 15 s on Bun, a `* * * * *` Cloudflare Cron Trigger, `POST /api/schedule/tick` for ops),
  claiming it atomically in `schedule_state`; slots at or before `createdAt` or the last schedule edit are
  skipped. A due slot records a
  `schedule` delivery and a run with event `{ source: "schedule", scheduledFor, cron, timezone }` and dedupe key
  `schedule:<scheduledFor>`; a disabled automation records an `ignored` delivery and advances its slot. A hook
  request to a schedule automation is `401 HookRejected`; replaying a schedule delivery runs its stored event
  without claiming a slot.
- Run notifications: when a run ends `failed` or `interrupted` (including a run that fails at claim),
  `Notifier` POSTs a JSON body (`text` for Slack plus `automation` and the run's fields, `result` included) to
  the automation's webhook secret and records the attempt (`sent`/`failed` + reason; never the webhook URL).
  Delivery is at-least-once (a transport error or 5xx is retried); `GET /api/notifications` and
  `auto notifications list` list the attempts. A `succeeded` or `cancelled` run never notifies.
- Team: one server is one team (`owner`, `admin`, `member`). Users sign in with Google, GitHub or an emailed link
  (Better Auth, `/api/auth/*`), only with an invited, verified address; every member may use everything but the
  team's management. `AUTO_ADMIN_TOKEN` acts as an owner. Off without `AUTO_AUTH_SECRET`.
- Runs: `queued → running → succeeded | failed | cancelled`, or back to `queued` / `interrupted` when a
  worker's lease expires. Logs are chunks: `GET /api/runs/:id/logs?after=<seq>`. A workflow's structured
  result is any JSON value (max 32 KiB, secrets masked) it writes to `$AUTO_STATE_DIR/result.json`; the
  worker reports it in `finish` and it is stored on the run as `result` (`null` when absent or invalid).
- Traces: a workflow appends OTLP/JSON lines to `AUTO_TRACE_FILE` (`$AUTO_STATE_DIR/traces-<attempt>.jsonl`);
  `runWorkflow` does it for every Effect span and `trace(name, options?, fn)` / `step` for a plain Node or Bun
  workflow. The worker masks and ships the spans under the lease; `GET /api/runs/:id/spans?after=<seq>`, the run page
  and `auto runs trace` show them (`src/domain/spanTree.ts` builds the rows). A tracing problem never fails a run.
- Executor protocol (`Bearer $AUTO_EXECUTOR_TOKEN`): `POST /api/executor/claim` → `{ runs: ClaimedRun[] }`,
  then `/api/executor/runs/:id/{heartbeat,logs,spans,finish}`.
- Workflow env: plain env, secret bindings, then `AUTO_EVENT`, `AUTO_RUN_ID`, `AUTO_AUTOMATION_ID`,
  `AUTO_AUTOMATION_NAME`, `AUTO_WORKDIR`, `AUTO_AUTO_DIR`, `AUTO_RUNTIME`, `AUTO_ATTEMPT`, `AUTO_STATE_DIR`,
  `AUTO_PORT_BASE`, `AUTO_URL`, `AUTO_TRACE_FILE`. Secret values are masked as `***` in logs.
- Steps: `step(name, schema?, fn)` from `@auto/sdk` saves the schema's JSON-encoded result in
  `$AUTO_STATE_DIR/steps/<name>.json` and reuses it on a resumed attempt; an SDK helper, not required by the
  platform (step files are not secret-masked).
- Effect workflows: `runWorkflow(program, { env?, openTelemetry?, serviceName?, resultSchema? })` from
  `@auto/sdk` provides the decoded `RunContext` as the `WorkflowContext` service, an `HttpClient`
  (`effect/http/FetchHttpClient`), an `auto.workflow` span and writes the returned value to
  `$AUTO_STATE_DIR/result.json`; `stepEffect(name, schema?, effect, options?)` is `step` for an Effect, adds
  an `auto.step.<name>` span and resolves its state dir from `options`/`WorkflowContext`/`AUTO_STATE_DIR`.
  With `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_TRACES_EXPORTER=otlp` / `OTEL_METRICS_EXPORTER=otlp` /
  `OTEL_LOGS_EXPORTER=otlp` it exports Effect's traces, metrics and logs over OTLP/HTTP JSON and flushes
  (bounded, 3 s) before the workflow settles; a malformed `OTEL_*` tuning variable disables export with a
  warning rather than failing the run. OTLP bypasses the worker's secret masking (never log secrets); auto
  stores the spans of the trace file only, not metrics or OTLP logs.
