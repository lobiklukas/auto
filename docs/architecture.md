# Architecture

The POC separates portable application code from the platform that hosts it.

## Flow

1. UI (`src/ui`, Effect UI) calls the portable HTTP API (`src/api.ts`): create/list/delete automations,
   list/get runs.
2. `POST /hooks/:automationId` reads the JSON event and asks the `Runs` service to trigger the automation.
3. `Runs` validates the automation, records a `running` run in the `RunStore`, calls the `Executor`
   boundary, then updates the run with the executor's result (stdout, stderr, exit code, status).
4. The executor process (`src/executor/server.ts`, `Command.Dev` under `alchemy dev`) receives
   `{ runId, automation, event }`, loads `.auto/auto.config.ts`, and runs the `setup` and `run` commands
   with the operator env plus `AUTO_*` variables. Local paths run in place; git URLs clone to a temp dir.
5. Under `alchemy dev`, the API Worker runs in workerd with D1 simulated locally, the UI runs on Vite, and
   the executor runs as a Bun child process on port 4123. `Cloudflare.Website.EffectUI` serves the client
   and forwards `/api/*` and `/hooks/*` to the API Worker through a service binding.

## Services and stores

- `Automations` (`src/core/automations.ts`): validation, id minting, store calls.
- `Runs` (`src/core/runs.ts`): run lifecycle, executor invocation, failure recording.
- `AutomationStore` / `RunStore` (`src/core/stores.ts`): capabilities; `memory*` adapters for tests,
  D1 adapters in `src/platform/cloudflare/d1.ts`.
- `Executor` (`src/core/executor.ts`): capability; HTTP adapter in `src/platform/executor.ts`.

## Design decisions

- **Runtime is declared** (`runtime` required in config) — no heuristics.
- **No required SDK**: the workflow is a process; event in via `AUTO_EVENT`, logs via stdout/stderr, result
  via exit code. `@auto/sdk` currently only provides `defineConfig` typing; durable steps/reporting can be
  added later as an opt-in.
- **Triggers are plain HTTP endpoints** (`POST /hooks/:id`). External sources are later adapters.
- **No orgs/auth** yet; local-only POC.
