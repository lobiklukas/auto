# Architecture

Portable application code (domain, core, HTTP routes, UI, executor) is separate from the platform that
hosts it. The contract every part implements is [`plans/contract.md`](plans/contract.md).

## Flow

1. The UI (`src/ui`, Effect UI) calls the portable HTTP API (`src/api.ts` → `src/http/*`) over
   same-origin fetch: automations CRUD, runs, logs, cancel, retry.
2. `POST /hooks/:automationId` hands the raw request to `Deliveries`. The automation's trigger handler
   (`src/core/triggers/`) verifies it; the request is stored as a delivery (rejected ones without the
   body) and evaluated — before the response for `http`, through `Background` for async kinds.
3. An accepted delivery becomes a `queued` run through `Runs.enqueue`, which applies the automation's
   dedupe policy atomically in the `RunStore`. The hook answers `202 { delivery, run }`.
4. An executor worker (`src/executor/main.ts`) polls `POST /api/executor/claim` with its free slots.
   `RunQueue.claim` first settles expired leases (requeue with the attempt kept, `interrupted`, or
   `cancelled` when cancel was requested or the automation is gone), then
   atomically moves queued runs to `running` — FIFO, within each automation's `concurrency` — and
   returns them with their automation and decrypted secrets.
5. For each claimed run the worker prepares a workspace (local directory in place, or a git clone at the
   automation's `ref`), loads `<autoDir>/auto.config.ts` in a short-lived `bun` process (the worker never
   imports repository code), and runs `setup` then `run` through the runtime adapter with the plain env,
   the secrets and the `AUTO_*` contract. Output and the finish error are masked; output is shipped in
   batches to `POST /api/executor/runs/:id/logs`; a heartbeat keeps the lease and carries cancel
   requests; the result goes to `.../finish`.
6. Under `alchemy dev`, the API Worker runs in workerd with D1 simulated locally, the UI runs on Vite, and
   the worker runs as a `Command.Dev` Bun process pointed at the Website URL. `Cloudflare.Website.EffectUI`
   serves the client and forwards `/api/*` and `/hooks/*` to the API Worker through a service binding.

## Services and stores

- `Automations` (`src/core/automations.ts` + `automationRules.ts`): validation, secret references, ids.
- `Secrets` (`src/core/secrets.ts`): AES-GCM through `SecretCipher`; values are revealed only to a claim.
- `Runs` (`src/core/runs.ts`): enqueue with dedupe, list, logs pages, cancel, retry.
- `RunQueue` (`src/core/runQueue.ts`): the server side of the executor protocol and lease expiry.
- `Deliveries` (`src/core/deliveries.ts`): record, verify, evaluate and replay hook requests.
- Stores (`src/core/stores.ts`): `AutomationStore`, `SecretStore`, `RunStore`, `RunLogStore`,
  `DeliveryStore`. The operations that race are single store operations (one SQL statement or D1
  batch): `AutomationStore.remove` deletes the automation and cancels its queued runs;
  `RunStore.enqueue` inserts only while the automation exists (and applies dedupe); `RunStore.claim`
  returns each run with its automation; `cancel` and `expireLeases`; `heartbeat`, `finish` (with an
  optional last log line) and `RunLogStore.append` act only under the run's lease, its worker and
  attempt, so a re-claimed run fences off its earlier attempt. So a run of a deleted automation is
  never queued or claimed.
  Memory adapters in `src/core/memory/` (automations, runs and logs share one `Ref`), D1 adapters in
  `src/platform/cloudflare/d1/`. `runStoreContract` (`src/core/testing.ts`) runs the same cases
  against both; the D1 run uses SQLite (`node:sqlite`) with `migrations/` applied.
- `Background` (`src/core/background.ts`): `waitUntil` on Workers, inline in tests.
- Executor seams (`src/executor/`): `ExecutorClient` (HTTP protocol), `Workspaces`, `Runtimes`
  (`process` today), `ExecutorSettings`.

## Design decisions

- **Runtime is declared** (`runtime` required in config) — no heuristics.
- **No required SDK**: the workflow is a process; event in via `AUTO_EVENT`, logs via stdout/stderr, result
  via exit code, durable state in `AUTO_STATE_DIR`.
- **Pull, not push**: the server never calls a worker, so a Worker-hosted API needs no route to the
  executor and a lost worker costs only its lease.
- **Leases are settled lazily** on every claim; the attempt budget (`maxAttempts`) bounds restarts.
- **Auth at the edge of the API**: admin token or session cookie for `/api/*`, executor token for
  `/api/executor/*`; hooks are verified by their trigger. With no tokens at all auth is off (local dev);
  the executor routes otherwise fail closed without their token, since a claim carries decrypted secrets.
