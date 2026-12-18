# auto

> Trigger endpoint → TypeScript workflow in your repository's `.auto` folder. We orchestrate; your code runs.

`auto` is an automation orchestrator. An operator creates an automation in the UI — a link to a repository
(or local folder), the `.auto` folder inside it, and the environment variables — then fires its HTTP
trigger endpoint. The executor prepares the repository, runs the workflow, and records the run (stdout,
stderr, exit code, status) for the dashboard.

## The workflow contract

`.auto/auto.config.ts` is typed by `@auto/sdk` and is the only file the platform reads beyond your own code:

```ts
import { defineConfig } from "@auto/sdk";

export default defineConfig({
  runtime: "container", // required: "isolate" | "container" | "sandbox" — never inferred
  setup: "bun install --frozen-lockfile", // optional, runs before every run
  run: "bun run .auto/workflow.ts", // the workflow command
  timeout: "30s", // optional, default 60s
});
```

The workflow is an ordinary program. It gets the trigger payload as `AUTO_EVENT` (JSON) in its
environment, along with the operator-defined env variables (e.g. `GREETING`) and
`AUTO_RUN_ID`, `AUTO_AUTOMATION_ID`, `AUTO_AUTOMATION_NAME`, `AUTO_WORKDIR`, `AUTO_AUTO_DIR`,
`AUTO_RUNTIME`. It reports by printing to stdout/stderr and exiting 0 or non-zero. No SDK import is
required to write or run a workflow.

`examples/hello-auto/.auto/` is the deterministic example: trigger it with `{"name":"auto"}` and it
prints `hola, auto!`.

## Layout

| Path                       | What                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/`              | Effect Schema contracts: `Automation`, `EnvVar`, `Run`, ids                                                                |
| `src/core/`                | Application services: `Automations`, `Runs`, `AutomationStore`/`RunStore` contracts + memory adapters, `Executor` boundary |
| `src/api.ts`               | Portable Effect HTTP routes: health, automations CRUD, runs, `POST /hooks/:id`                                             |
| `src/executor/`            | Local Bun executor process (`run.ts` runs a workflow, `server.ts` is the HTTP process)                                     |
| `src/platform/cloudflare/` | Alchemy stack: D1 database, API Worker, Website edge, stack composition                                                    |
| `src/ui/`                  | Effect UI (Elm-style Effect frontend) app                                                                                  |
| `packages/sandbox*`        | Kept sandbox runtime seam (`SandboxRuntime`, in-process and Kubernetes implementations)                                    |
| `packages/sdk/`            | `@auto/sdk` — `defineConfig` and the config schema                                                                         |
| `migrations/`              | D1 SQL migrations (applied by Alchemy in dev and on deploy)                                                                |
| `test/`                    | Alchemy dev-stack integration test (D1 simulator + Worker + Command.Dev executor + real workflow)                          |

## Run it

Requires [mise](https://mise.jdx.dev) (it installs the pinned Bun and Node).

```sh
mise install
mise run dev          # alchemy dev: D1 + API Worker + Website + local executor
```

The output prints the Website URL (http://127.0.0.1:5173). Create an automation in the UI with
`repo: examples/hello-auto`, `autoDir: .auto`, env `GREETING=hola`, then hit the shown trigger URL:

```sh
curl -X POST http://localhost:5173/hooks/<automation-id> -H 'content-type: application/json' -d '{"name":"auto"}'
```

Verify:

```sh
mise run check        # typecheck, lint, tests, format check
mise run build        # Vite build of the UI
mise run test:e2e     # Playwright browser tests (run test:e2e:install once)
```

## Design notes

- **Runtime is declared, never inferred.** `runtime` is required in `auto.config.ts`; the platform never
  guesses a tier from the repository contents.
- **No SDK required.** The platform contract is a process: event in via env, logs out via stdout/stderr,
  result via exit code. A minimal opt-in SDK for durable steps and structured reports can layer on this
  contract later without changing it.
- **Triggers are simple HTTP endpoints** for now; external sources (Sentry, GitHub, cron) are a later
  adapter over the same `POST /hooks/:id` shape.
- **No orgs or auth in the POC.** The API is local-only.
