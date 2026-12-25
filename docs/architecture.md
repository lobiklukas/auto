# Architecture

Portable application code (domain, core, HTTP routes, UI, executor) is separate from the platform that
hosts it. The contract every part implements is [`plans/contract.md`](plans/contract.md).

## Flow

1. The UI (`src/ui`, Effect UI: one page per route in `src/ui/pages/`, the login page while the API
   answers 401) and the `auto` CLI (`src/cli`; `auto mcp` serves the same API as an MCP server over
   stdio) call the portable HTTP API
   (`src/api.ts` → `src/http/*`) through one typed client, `AutoClient` (`src/client`): automations,
   secrets, runs, logs, deliveries, notifications, cancel, retry, manual runs, and the hook. The UI reads through
   `Query` services (`src/ui/{automations,secrets,runs,deliveries}/`, one per read, tagged so a write
   invalidates what it changed); a page's filter and selection are its route's search.
2. `POST /hooks/:automationId` hands the raw request to `Deliveries`. The automation's trigger handler
   (`src/core/triggers/`) verifies it; the request is stored as a delivery (rejected ones without the
   body) and evaluated — before the response for `http`, through `Background` for async kinds. The
   `sentry` handler checks `Sentry-Hook-Signature`, answers `pending`, then reads the issue and its latest
   event through `SentryApi` and applies the trigger's filters (`sentryWebhook.ts` reads the webhook,
   `sentryFilters.ts` decides and builds the run's `SentryEvent`).
3. An accepted delivery becomes a `queued` run through `Runs.enqueue`, which applies the automation's
   dedupe policy atomically in the `RunStore`. The hook answers `202 { delivery, run }`.
   A `schedule` automation has no hook: its scheduler (`src/core/scheduler.ts`) lists automations, computes
   each one's latest due slot, claims it atomically in `ScheduleStore`, and records a `schedule` delivery and
   run through `Deliveries.recordScheduled` (the same enqueue path, dedupe key `schedule:<scheduledFor>`). The
   Bun server forks the 15 s ticker; the Cloudflare API Worker wires a `* * * * *` Cron Trigger; a failed
   automation is logged without stopping the others.
4. An executor worker (`src/executor/main.ts`) polls `POST /api/executor/claim` with its free slots.
   `RunQueue.claim` first settles expired leases (requeue with the attempt kept, `interrupted`, or
   `cancelled` when cancel was requested or the automation is gone), then
   atomically moves queued runs to `running` — FIFO, within each automation's `concurrency` — and
   returns them with their automation and decrypted secrets. Every settled `failed` or `interrupted` run,
   including one whose claim cannot start, is handed to `Notifier` through `Background`.
5. For each claimed run the worker prepares a workspace (local directory in place, or a checkout of the
   automation's `ref`: a clone sharing the objects of the repository's bare mirror, kept across the run's
   attempts), loads `<autoDir>/auto.config.ts` in a short-lived `bun` process on the run's first attempt
   (the worker never imports repository code; resumed attempts reuse the kept copy), and runs `setup` then `run` through the runtime adapter with the plain env,
   the secrets and the `AUTO_*` contract: host shells (`process`), or `docker exec` steps in one container
   per attempt (`container`), removed with the run's compose projects when the attempt ends. Output and the finish error are masked; output is shipped in
   batches to `POST /api/executor/runs/:id/logs`; a heartbeat keeps the lease and carries cancel
   requests; the spans the workflow appends to `$AUTO_TRACE_FILE` (OTLP/JSON lines, `otlp.ts`) are masked and
   shipped the same way to `.../spans` (`traceShipper.ts`); the run's `$AUTO_STATE_DIR/result.json` (masked, up to 32 KiB) is read when the attempt ends
   and its result goes to `.../finish`.
6. Under `alchemy dev`, the API Worker runs in workerd with D1 simulated locally, the UI runs on Vite, and
   the worker runs as a `Command.Dev` Bun process pointed at the Website URL. `Cloudflare.Website.EffectUI`
   serves the client and forwards `/api/*` and `/hooks/*` to the API Worker through a service binding.

## Platforms

The portable parts (domain, core, routes, UI, executor) run unchanged on two hosts. Both use the same
store SQL: `src/platform/d1/` is written against D1's prepared-statement API (`D1Client`), which a
Workers `D1Database` provides on Cloudflare and `sqliteD1Client` (`node:sqlite`, built into Bun and Node)
provides on a VM. `migrations/` is the one schema for both.

|                | Cloudflare (`src/platform/cloudflare/`)                       | Self-hosted (`src/platform/bun/`)                                                                                |
| -------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Entry          | API Worker + Website edge (Alchemy stack)                     | `main.ts`: one Bun process (`mise run serve`, Docker image)                                                      |
| Routes and UI  | API Worker; static assets with SPA fallback via the edge      | The same split in one `HttpServer`: `/api/*`, `/hooks/*` → `apiRoutes`, the rest → `dist/` (SPA fallback)        |
| Stores         | D1                                                            | SQLite file (`AUTO_DB_PATH`), WAL, `busy_timeout`; migrations applied at boot and recorded in `auto_migrations`  |
| Background     | `waitUntil`                                                   | Fibers in the server's scope                                                                                     |
| Lease expiry   | On every claim                                                | On every claim and every half lease (`src/core/leaseExpiry.ts`)                                                  |
| Schedule ticks | Cloudflare Cron Trigger `* * * * *` (`src/core/scheduler.ts`) | A 15 s fiber (`runScheduleTicker`); `POST /api/schedule/tick` runs one pass on either host                       |
| Executor       | `Command.Dev` under `alchemy dev`; bring your own on deploy   | `src/executor/main.ts` as a separate process or container (`mise run worker`)                                    |
| TLS, headers   | Cloudflare; `public/_headers`                                 | Caddy (`deploy/vm/Caddyfile`, the same headers, tested); `AUTO_PUBLIC_URL` gives the origin requests are seen at |

`src/platform/serverConfig.ts` reads the settings both share (tokens, secret key, lease length). The
self-hosted server listens on loopback unless `HOST` says otherwise (the image sets `0.0.0.0`), and logs
every response but a successful claim or health poll. It shuts down on SIGTERM: it stops taking
requests, gives in-flight ones 20 s (`REQUEST_DRAIN` in `main.ts`) and background work 10 s
(`BACKGROUND_DRAIN` in `server.ts`), then closes the database. Deployment:
[`../deploy/vm/README.md`](../deploy/vm/README.md).

## Services and stores

- `Automations` (`src/core/automations.ts` + `automationRules.ts`): validation, secret references, ids.
- `Secrets` (`src/core/secrets.ts`): AES-GCM through `SecretCipher`; values are revealed only to a claim.
- `Runs` (`src/core/runs.ts`): enqueue with dedupe, list, logs and trace pages, cancel, retry.
- `RunQueue` (`src/core/runQueue.ts`): the server side of the executor protocol and lease expiry; hands every
  settled `failed` or `interrupted` run (including one that failed at claim) to `Notifier` through `Background`.
- `Notifier` (`src/core/notifier.ts`): POSTs an automation's run notification to its webhook secret and records
  the attempt; `Notifications` (`src/core/notifications.ts`) lists the attempts for the API;
  `NotificationSender` (`src/core/notificationSender.ts`): one implementation over `HttpClient` (10 s,
  transient retries, at-least-once; failure reasons carry no URL), over `fetch` on both hosts
  (`fetchNotificationSender`).
- `Deliveries` (`src/core/deliveries.ts`): record, verify, evaluate and replay hook requests, record
  an operator's manual run (`POST /api/automations/:id/runs`, source `manual`, past the trigger), and record
  a due schedule slot (`recordScheduled`, source `schedule`).
- `Scheduler` (`src/core/scheduler.ts`): `tick` claims each schedule automation's latest due slot (at most
  one per tick; skipped at or before its `createdAt` or latest schedule edit; a disabled automation is recorded
  `ignored` and advances) and `runScheduleTicker` repeats every 15 seconds. `ScheduleStore.claimSlot` is one
  atomic compare-and-advance statement over `schedule_state`, so two tickers never double-fire; `Automations.patch`
  advances the slot when a schedule trigger changes, and `AutomationStore.remove` deletes the automation's row.
- `Team` (`src/core/team.ts`): members, roles and invitations, and which addresses may sign up; `Mailer`
  (`src/core/mailer.ts`) sends its emails through Resend over `HttpClient`, or is off.
- `SignIn` (`src/http/signIn.ts`): the seam to the sign-in library. `src/platform/signIn/betterAuth.ts` implements it
  with Better Auth for both hosts, over D1 or the server's own SQLite connection, without transactions on either (one
  held across awaits would take in the stores' statements). `requireViewer` (`src/http/auth.ts`) turns a request into
  a `CurrentViewer`. Better Auth adds the `auth_users` rows, `TeamStore` reads and changes them.
- Stores (`src/core/stores.ts`): `AutomationStore`, `SecretStore`, `RunStore`, `RunLogStore`, `RunSpanStore`,
  `DeliveryStore`, `NotificationStore`, `ScheduleStore`, `TeamStore`. The operations that race are single store operations (one SQL statement or D1
  batch): `AutomationStore.remove` deletes the automation and cancels its queued runs;
  `RunStore.enqueue` inserts only while the automation exists (and applies dedupe); `RunStore.claim`
  returns each run with its automation; `cancel` and `expireLeases`; `heartbeat`, `finish` and
  `RunLogStore.append` and `RunSpanStore.append` act only under the run's lease, its worker and
  attempt, so a re-claimed run fences off its earlier attempt. So a run of a deleted automation is
  never queued or claimed.
  Memory adapters in `src/core/memory/` (automations, runs, logs and spans share one `Ref`; schedule slots are a `Map`),
  D1 adapters in `src/platform/d1/`. `storeContract` (`src/core/testing.ts`) runs the same cases
  against both; the D1 run uses the production SQLite driver on a WAL file with `migrations/` applied.
- `SentryApi` (`src/core/sentryApi.ts`): reads an issue and its latest event (bearer token, 10 s per
  call), decoded down to what the filters need. One implementation over `HttpClient`; both hosts provide
  it over `fetch` (`fetchSentryApi`), tests a stand-in.
- `Background` (`src/core/background.ts`): `waitUntil` on Workers, fibers in the server's scope on Bun
  (`scopedBackground`, drained on shutdown), inline in tests.
- Executor seams (`src/executor/`): `ExecutorClient` (HTTP protocol), `Workspaces` over `Mirrors`
  (`mirrors.ts`: bare mirror per URL, fetch and `clone --shared` under an in-process mutex plus a
  refreshed lock file, `fileLock.ts`), `Runtimes` (`runtime/contract.ts`: an adapter opens a session per
  attempt; `runtime/process.ts`, `runtime/container.ts`), `DockerCli` (`docker/`: run args, image
  pull/build by context hash, env file, cleanup by label), `ExecutorSettings` (what a run needs, shared
  with `auto run`) and `WorkerSettings` (the pull loop's). The run's config is kept
  per run (`autoConfig.ts`). The pull loop (`worker.ts`) tracks the runs it holds, and a janitor
  (`janitor.ts`), at start and hourly, removes the containers of runs it does not hold and prunes
  (`retention.ts`) the dirs of runs let go longer than `AUTO_STATE_RETENTION` ago.

## Design decisions

- **Runtime is declared** (`runtime` required in config) — no heuristics.
- **No required SDK**: the workflow is a process; event in via `AUTO_EVENT`, logs via stdout/stderr, result
  via exit code, durable state in `AUTO_STATE_DIR`.
- **Isolation is the container, durability the dirs**: a `container` run sees only its checkout and its
  state dir, read-write, and its mirror, read-only, at their host paths (so a workflow driving the host's
  Docker can bind-mount them); both dirs outlive the attempt, so a resumed attempt continues where the
  last one stopped. The isolation holds only without `docker: true`, and `process` runs have none. It
  covers files and processes, not the network: a run container has unrestricted egress on Docker's
  default bridge.
- **Pull, not push**: the server never calls a worker, so a Worker-hosted API needs no route to the
  executor and a lost worker costs only its lease.
- **Leases are settled lazily** on every claim, and on a timer on the self-hosted server; the attempt
  budget (`maxAttempts`) bounds restarts.
- **One server, one team**: a user's role is a field of the user, and signing in with an invited, verified address is
  how an invitation is accepted. So there is no "signed in but not a member" state, and Better Auth's organization
  plugin is not used (see [`research/users-and-auth.md`](research/users-and-auth.md)).
- **Auth at the edge of the API**: admin token or a user's session for `/api/*`, executor token for
  `/api/executor/*`; hooks are verified by their trigger. With no tokens at all auth is off (local dev);
  the executor routes otherwise fail closed without their token, since a claim carries decrypted secrets.
