# auto

> Trigger endpoint → TypeScript workflow in your repository's `.auto` folder. We orchestrate; your code runs.

`auto` is an automation orchestrator. An operator creates an automation — a link to a repository (or
local folder), the `.auto` folder inside it, its environment and secrets, and its run policy — then
fires its trigger endpoint. The server records the request as a **delivery** and queues a **run**; an
executor worker claims the run, prepares the repository, runs the workflow, and streams its logs back.
The dashboard follows the run live and can cancel or retry it.

The full contract (schemas, routes, executor protocol) is [`docs/plans/contract.md`](docs/plans/contract.md).

## The workflow contract

`.auto/auto.config.ts` is typed by `@auto/sdk` and is the only file the platform reads beyond your own code:

```ts
import { defineConfig } from "@auto/sdk";

export default defineConfig({
  runtime: "process", // required: "process" | "container" | "sandbox" — never inferred
  setup: "bun install --frozen-lockfile", // optional, runs before every attempt
  run: "bun run .auto/workflow.ts", // the workflow command
  timeout: "30s", // optional, default 60s, max 12h
});
```

The executor runs `runtime: "process"` today (a host process); `container` and `sandbox` are declared
in the schema and fail clearly until their adapters land.

The workflow is an ordinary program. It gets the trigger payload as `AUTO_EVENT` (JSON) in its
environment, along with the operator-defined env variables (e.g. `GREETING`), its secret bindings, and:

| Variable                                     | Value                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `AUTO_RUN_ID`, `AUTO_ATTEMPT`                | The run, and its attempt (1, then +1 each time a lost run is resumed) |
| `AUTO_AUTOMATION_ID`, `AUTO_AUTOMATION_NAME` | The automation                                                        |
| `AUTO_WORKDIR`, `AUTO_AUTO_DIR`              | The checked-out repository and the `.auto` folder inside it           |
| `AUTO_RUNTIME`                               | The config's `runtime`                                                |
| `AUTO_STATE_DIR`                             | A directory kept across the attempts of one run (durable state)       |
| `AUTO_PORT_BASE`                             | The first of 100 ports no other run on the same worker uses           |
| `AUTO_URL`                                   | The server's base URL                                                 |

It reports by printing to stdout/stderr and exiting 0 or non-zero. Secret values are masked as `***`
in the stored logs. No SDK import is required to write or run a workflow.

`examples/hello-auto/.auto/` is the deterministic example: trigger it with `{"name":"auto"}` and it
prints `hola, auto!`.

## Runs

```text
queued ──claim──▶ running ──finish──▶ succeeded | failed | cancelled
                     └─ worker lost ──▶ queued again (attempt kept) or interrupted after maxAttempts
```

- `POST /hooks/:automationId` answers `202 { delivery, run }` at once; it never waits for the workflow.
- Each automation has a `concurrency` limit, a `maxAttempts` budget and a `dedupe` policy (`none`,
  `active`, `active-or-succeeded`) for runs that carry a dedupe key.
- Workers pull: `POST /api/executor/claim` hands out queued runs FIFO, with their automation and
  decrypted secrets; the worker heartbeats the lease, streams logs, and finishes the run.
- `GET /api/runs/:id/logs?after=<seq>` reads logs while the run is going; `POST /api/runs/:id/cancel`
  and `POST /api/runs/:id/retry` cancel and retry.

## Layout

| Path                       | What                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/domain/`              | Effect Schema contracts: `Automation`, `Trigger`, `Secret`, `Delivery`, `Run`, executor protocol, ids   |
| `src/core/`                | Services (`Automations`, `Secrets`, `Runs`, `RunQueue`, `Deliveries`), store contracts, memory stores   |
| `src/http/`, `src/api.ts`  | Portable Effect HTTP routes, one module per resource, and the error → status mapping                    |
| `src/executor/`            | The executor worker: pull loop, workspace (local dir or git clone), runtime, log shipping               |
| `src/platform/d1/`         | The stores' SQL over D1's statement API; `node:sqlite` driver and boot migrations for SQLite            |
| `src/platform/cloudflare/` | Alchemy stack: D1, API Worker (`waitUntil` background), Website edge, dev executor                      |
| `src/platform/bun/`        | Self-hosted Bun server: API + built UI, SQLite, background fibers, lease-expiry timer                   |
| `src/ui/`                  | Effect UI app: automations, runs with live logs, cancel and retry                                       |
| `packages/sdk/`            | `@auto/sdk` — `defineConfig` and the config schema                                                      |
| `packages/sandbox*`        | Kept sandbox runtime seam (`SandboxRuntime`, in-process and Kubernetes implementations)                 |
| `migrations/`              | SQL migrations (applied by Alchemy to D1, and by the Bun server to SQLite at boot)                      |
| `test/`                    | Integration tests: the Alchemy dev stack, and the self-hosted server + worker, each running a workflow  |
| `deploy/vm/`               | Single-VM deployment: compose (server, worker, Caddy), `.env.example`, runbook; image from `Dockerfile` |
| `e2e/`                     | Playwright tests over the built UI and the in-process API                                               |

## Run it

Requires [mise](https://mise.jdx.dev) (it installs the pinned Bun and Node).

```sh
mise install
mise run dev          # alchemy dev: D1 + API Worker + Website + a local executor worker
```

The output prints the Website URL (http://127.0.0.1:5173). Create an automation in the UI with
`repo: examples/hello-auto`, `autoDir: .auto`, env `GREETING=hola`, then hit the shown trigger URL:

```sh
curl -X POST http://localhost:5173/hooks/<automation-id> -H 'content-type: application/json' -d '{"name":"auto"}'
# → 202 {"delivery":{…,"status":"accepted"},"run":{"id":"run_…","status":"queued",…}}
curl http://localhost:5173/api/runs/<run-id>/logs
```

Configuration (all optional in local dev):

| Server (API Worker)   | Meaning                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `AUTO_ADMIN_TOKEN`    | Bearer token (or `auto_session` cookie) for `/api/*`; unset = open, warned                 |
| `AUTO_EXECUTOR_TOKEN` | Bearer token for `/api/executor/*`; unset = closed (open only with no admin token), warned |
| `AUTO_SECRET_KEY`     | Base64 32-byte AES-GCM key for secrets; unset = secrets cannot be used                     |
| `AUTO_LEASE_MS`       | Run lease length, 3000..3600000 (default 60000); workers heartbeat every third of it       |

| Executor worker         | Meaning                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `AUTO_URL`              | The server to pull from (required)                                         |
| `AUTO_EXECUTOR_TOKEN`   | Sent as the bearer token                                                   |
| `AUTO_WORKER_ID`        | Default `<hostname>-<pid>`                                                 |
| `AUTO_WORKER_SLOTS`     | Runs at once, 1..64 (default 2)                                            |
| `AUTO_STATE_ROOT`       | Parent of each run's `AUTO_STATE_DIR` (default `.auto-state`)              |
| `AUTO_WORK_ROOT`        | Where git repos are cloned (default `$TMPDIR/auto-work`)                   |
| `AUTO_PORT_RANGE_START` | Slot `n` gets `AUTO_PORT_BASE = start + n × 100`, 1..59136 (default 20000) |
| `AUTO_POLL_INTERVAL`    | Claim interval, e.g. `500 millis` (default `1 second`)                     |

Verify:

```sh
mise run check        # typecheck, lint, tests (incl. the dev-stack and self-hosted tests), format check
mise run build        # Vite build of the UI
mise run test:e2e     # Playwright browser tests (run test:e2e:install once)
```

## Self-hosted (Bun + SQLite, no Cloudflare)

The same routes and UI from one Bun process, with the state in a SQLite file:

```sh
mise run serve        # builds the UI, then serves API + UI on http://localhost:8080 (data/auto.db)
mise run worker       # in a second terminal: an executor pulling from AUTO_URL (default http://localhost:8080)
```

The server takes the API Worker's settings above, plus:

| Self-hosted server | Meaning                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `HOST`             | Listen address (default `127.0.0.1`; the Docker image sets `0.0.0.0`)                       |
| `PORT`             | Listen port (default 8080)                                                                  |
| `AUTO_DB_PATH`     | The SQLite file (default `data/auto.db`); created and migrated at boot                      |
| `AUTO_PUBLIC_URL`  | The origin users reach, e.g. `https://auto.example.com` behind a TLS proxy (secure cookies) |

Expired leases are also settled on a timer (every half lease), so a lost worker's runs are requeued
even when no worker is claiming. To run it on a VM with Docker and automatic TLS, see
[`deploy/vm/README.md`](deploy/vm/README.md).

## Design notes

- **Runtime is declared, never inferred.** `runtime` is required in `auto.config.ts`; the platform never
  guesses a tier from the repository contents.
- **No SDK required.** The platform contract is a process: event in via env, logs out via stdout/stderr,
  result via exit code. Durable work keeps its state in `AUTO_STATE_DIR` and resumes on the next attempt.
- **Workers pull.** The server never calls an executor; any number of workers claim runs over HTTP, and a
  run whose worker disappears is requeued when its lease expires.
- **Every hook request is a delivery.** Accepted, ignored, rejected or failed, it is recorded with the
  reason, so a trigger can be debugged and replayed.
