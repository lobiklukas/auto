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
| `AUTO_TRACE_FILE`                            | Where to append OpenTelemetry spans (see [Traces](#traces))           |

It reports by printing to stdout/stderr and exiting 0 or non-zero. To report a structured result, write any
JSON value (at most 32 KiB) to `$AUTO_STATE_DIR/result.json`; the executor reads it when the attempt ends
(failed, timed-out and cancelled runs included) and stores it on the run, where the API, `auto run` and the
run page show it. A missing file is `result: null`; invalid, unreadable or oversized JSON is ignored with a
`system` log line. Secret values are masked as `***` in the stored logs and in the result. No SDK import is
required to write or run a workflow.
`runContext()` from `@auto/sdk` decodes these variables (and the event, with an optional Schema) into
a typed object for a workflow that wants them.

`examples/hello-auto/.auto/` is the deterministic example: trigger it with `{"name":"auto"}` and it
prints `hola, auto!`.

### Checkpointed steps

`step()` from `@auto/sdk` runs a unit of work once per run and reuses its saved result on a resumed
attempt (a run whose worker was lost, retried as attempt 2, 3, …):

```ts
import { step } from "@auto/sdk";
import { Schema } from "effect";

const Triage = Schema.Struct({ app: Schema.String, testFile: Schema.String });
const triage = await step("triage", Triage, async () => {
  // ...work that should not run twice
  return { app, testFile };
});
```

The first call runs the function, encodes its result to the schema's JSON form and saves it in
`$AUTO_STATE_DIR/steps/triage.json`; a later call for the same name in the same run reads that file and
returns the schema's decoded value without calling the function again, so the first call and a resumed
attempt return the identical decoded value (a `Date` field round-trips through `Schema.DateFromMillis`).
Without a Schema the value is plain JSON returned as `unknown`: `undefined`, `Date`, non-finite numbers,
functions and other non-JSON values throw `StepError`. A corrupt file or a value that does not match the
Schema also throws `StepError` naming the step and file rather than silently redoing the work; to recover,
delete the step file or use a new step name. Step files are not secret-masked: do not store secrets in
step results.

### Effect workflows

`runWorkflow()` from `@auto/sdk` runs a workflow written as an Effect program: it decodes the run context
and provides it as the `WorkflowContext` service, provides an `HttpClient` over `fetch`, wraps the
program in an `auto.workflow` span, and writes the returned value to `$AUTO_STATE_DIR/result.json`
(unless it is `undefined`). `stepEffect()` is the Effect version of `step()`: it adds an
`auto.step.<name>` span (`auto.step` and `auto.step.cached` attributes) and returns the saved journal
value on a resumed attempt without running the effect again (concurrent calls for the same step share the
first run's outcome, success or failure).

```ts
import { Effect, Schema } from "effect";
import { runWorkflow, stepEffect, WorkflowContext } from "@auto/sdk";

const Greeting = Schema.Struct({ greeting: Schema.String });

const program = Effect.gen(function* () {
  const context = yield* WorkflowContext;
  const greeted = yield* stepEffect(
    "greet",
    Greeting,
    Effect.succeed({ greeting: `hello, ${context.automationName}` }).pipe(
      Effect.withSpan("greet.work"),
    ),
  );
  return { greeted, runId: context.runId, attempt: context.attempt };
});

await runWorkflow(program);
```

`examples/effect-auto/.auto/` is the deterministic Effect example: `stepEffect` with a Schema, a nested
`Effect.withSpan`, `Effect.log` and a `Metric.counter`. `runWorkflow(program, options?)` takes `env` (the
`AUTO_*` and `OTEL_*` environment, replacing `process.env` without mutating it, and the program's
`ConfigProvider` for `Config`), `openTelemetry` (default `true`), `serviceName` (default
`OTEL_SERVICE_NAME`, then `auto-workflow`) and `resultSchema` (encodes the result to JSON and decodes it
back). `stepEffect` resolves its state dir from `options.stateDir`, `options.env.AUTO_STATE_DIR`, the run's
`WorkflowContext.stateDir` (so it works inside `runWorkflow`) or `process.env.AUTO_STATE_DIR`. The program
may use `WorkflowContext` and `HttpClient`; provide any other service before calling `runWorkflow`. A
failure is logged with `Effect.logError`, the exporters are flushed (for at most 3 s), and the returned
promise rejects with the error, so a top-level `await runWorkflow(program)` exits non-zero. A result that
is not JSON-serialisable (or does not match `resultSchema`) rejects with `StepError` and writes no
`result.json`.

#### Sending telemetry to a collector

auto shows a run's trace without any of this (see [Traces](#traces)). To send it elsewhere too, along with
metrics and logs, use Effect's OpenTelemetry export:

Effect 4 ships OpenTelemetry export: when the standard `OTEL_*` variables are set, `runWorkflow` sends
Effect's traces, metrics and logs straight to an OTLP/HTTP collector, and flushes them before the
workflow settles (success or failure):

| Variable                      | Value                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector base URL, e.g. `http://localhost:4318` (`/v1/traces`, `/v1/metrics`, `/v1/logs`) |
| `OTEL_TRACES_EXPORTER=otlp`   | Export spans: `Effect.withSpan`, `stepEffect` and your program's spans                     |
| `OTEL_METRICS_EXPORTER=otlp`  | Export metrics (`Metric.counter`, …)                                                       |
| `OTEL_LOGS_EXPORTER=otlp`     | Export logs (`Effect.log`, …)                                                              |
| `OTEL_SERVICE_NAME`           | `service.name` resource attribute (default `auto-workflow`)                                |
| `OTEL_EXPORTER_OTLP_HEADERS`  | Extra headers, e.g. `Authorization=Bearer …`                                               |

Each signal exports only when the endpoint is set and its own `OTEL_*_EXPORTER` includes `otlp`: an
endpoint alone sends nothing. Set the variables on the automation's `env` (or bind secrets and reference
them by name). `examples/effect-auto` runs without any of them. The program runs inside an
`auto.workflow` root span (named `auto.workflow <automationName>` when the automation has a name); the
resource carries `service.name` and the run's `auto.run_id`, `auto.automation_id`, `auto.automation_name`
and `auto.attempt`.

`OTEL_SERVICE_NAME` is the env knob for `service.name`: unset or blank uses `auto-workflow`, and an explicit
`options.serviceName` takes precedence over it. The SDK always sets `service.name` on the resource, so
`OTEL_RESOURCE_ATTRIBUTES=service.name=…` is overridden. Each flush waits at most 3 s, so a collector that
accepts a request and never answers cannot hang the workflow, and a malformed `OTEL_*` tuning variable
(e.g. `OTEL_EXPORTER_OTLP_TIMEOUT=5s`) disables OTLP export with a warning instead of failing the run.

A local collector:

```sh
docker run --rm -p 4318:4318 -p 16686:16686 jaegertracing/all-in-one
```

Then open the Jaeger UI at http://localhost:16686. The spans have the same ids there and in auto. Other places
that take OTLP/HTTP:

- [motel](https://github.com/kitlangton/motel), a local viewer (`bunx @kitlangton/motel`):
  `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:27686`.
- [Sentry](https://docs.sentry.io/concepts/otlp/direct/traces/): `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` set to the
  project's OTLP traces URL, and a secret bound as `OTEL_EXPORTER_OTLP_TRACES_HEADERS` with
  `x-sentry-auth=sentry sentry_key=<public key>`.

`auto` stores spans only, not metrics or OTLP logs.

OTLP export goes directly from the workflow process to the collector and bypasses the worker's secret
masking of logs and results: do not log or emit secrets.

### Traces

Every run page shows the OpenTelemetry spans the workflow recorded as a waterfall: what ran inside what, for
how long, and what failed. `auto runs trace <id>` prints the same tree, and `auto run` prints it after a
local run, with no server. Nothing has to be configured:

- **Effect:** `runWorkflow()` records every span of the program: `Effect.withSpan`, `Effect.fn`,
  `stepEffect`, and Effect's own modules such as `effect/ai`. `Effect.log` lines appear as events on their span.
- **Plain Node or Bun:** wrap work in `trace()`. A nested call is a child span, and a throw is the span's error.
  `step()` is traced too.

  ```ts
  import { trace } from "@auto/sdk";

  const files = await trace("list files", { attributes: { dir: "docs" } }, async (span) => {
    const files = await readdir("docs");
    span.setAttributes({ count: files.length });
    return files;
  });
  ```

- **Any other language:** append OTLP/JSON to the file `AUTO_TRACE_FILE` names, one
  `{"resourceSpans":[…]}` object per line (the
  [OpenTelemetry file exporter](https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/) format).

Spans with OpenTelemetry's `gen_ai.*` attributes are shown as what an agent did: `gen_ai.operation.name` `invoke_agent`,
`chat` or `execute_tool`, with the model, its tokens, and messages and tool input/output as readable text.

`examples/agent-auto` is an agent that calls several tools, written with Effect (`.auto`) and without
(`.auto-node`). Its model is scripted, so it needs no API key:

```sh
auto run examples/agent-auto                          # the trace in the terminal
auto run examples/agent-auto --auto-dir .auto-node
mise run trace:demo                                   # both on a throwaway server, with links to their pages
```

The worker masks secret values in a trace as it does in logs. Prompts and tool results are stored as they are
otherwise: do not put personal data in span attributes. At most 5 000 spans of an attempt are kept, and long
values are cut (see [the contract](docs/plans/contract.md)). A trace that is incomplete says so in the run's log.

### Runtimes

| `runtime`   | Where the commands run                                                                    |
| ----------- | ----------------------------------------------------------------------------------------- |
| `process`   | A host shell of the worker's user, with the worker's env (minus `AUTO_*`). Not a sandbox. |
| `container` | One Docker container per attempt; `setup` and `run` are `docker exec` steps in it         |
| `sandbox`   | Declared in the schema; the executor refuses it with a clear error                        |

A `process` run also gets whatever the worker holds, the Docker socket included: on a worker with the
socket (the VM deploy) it is root on the host.

A container run takes these extra config fields (the other runtimes refuse them):

```ts
export default defineConfig({
  runtime: "container",
  image: "oven/bun:1.4.5", // pulled when missing; or dockerfile: ".auto/Dockerfile" (exactly one)
  resources: { cpus: 2, memory: "12g" }, // optional --cpus / --memory
  cache: ["bun:/tmp/.bun-cache"], // optional named volumes, kept across runs of the automation
  docker: true, // optional: mount the host's Docker socket (compose, testcontainers)
  run: "bun run .auto/workflow.ts",
});
```

- A `dockerfile` is built with its own directory as the context and tagged `auto-image:<hash of that
  directory>`, so an unchanged one is not rebuilt. Every attempt hashes the whole directory, so keep the
  Dockerfile in a directory of its own (`.auto/`), not at the repository's root. Built images pile up:
  remove them with `docker image ls --quiet auto-image | xargs -r docker image rm`.
- The container runs as the worker's `uid:gid` with `HOME=/tmp` (unless the env sets `HOME`) and
  `host.docker.internal` pointing at the host. Its env is the plain env, the secrets and `AUTO_*` only,
  passed through a `0600` env file in a worker-private temp dir, deleted once the container starts (never
  argv); a value with a line break cannot be passed and fails the run.
- The checkout (or local repo) and `AUTO_STATE_DIR` are mounted read-write at their host paths, so
  `AUTO_WORKDIR` and `AUTO_STATE_DIR` are the same inside and out, and a `docker: true` workflow can hand
  them to its own bind mounts. A checkout's git mirror is mounted read-only at its host path too.
- The container is on Docker's default bridge network: it reaches the host as `host.docker.internal`,
  but not a host name such as the VM deploy's `AUTO_URL` (`http://server:8080`), which only the compose
  network resolves. Its egress is not restricted: the isolation is of files and processes, not of the
  network (the VM runbook blocks the cloud metadata server).
- The image needs `sh` (the steps run as `sh -c`) and `tail` (the container idles on `tail -f /dev/null`);
  with `docker: true` also `stat`, and with `cache` entries `chown`. A distroless or `scratch` image has
  none of these. The container runs with `no-new-privileges`, so a setuid binary (`sudo`) does not work.
- When the attempt ends (finish, cancel, timeout, lost lease) the worker removes the run's containers and
  every compose project named `auto-$AUTO_RUN_ID` or `auto-$AUTO_RUN_ID-<suffix>`, with their volumes and
  networks. Name your compose projects that way (`docker compose -p "auto-$AUTO_RUN_ID"`). Containers,
  images and volumes a `docker: true` workflow starts otherwise are its own to remove. The worker's janitor
  also removes, at start and hourly, the containers of runs it no longer holds.
- `docker: true` gives the workflow root on the worker's host: keep it to trusted repositories.

`examples/hello-auto/.auto-container/` runs the hello example in `oven/bun:1.4.5`;
`examples/compose-auto/` starts a compose project with `docker: true`.

### Repositories

A local path (relative to the worker's directory) runs in place. A git URL is fetched into one bare
mirror per URL (`AUTO_MIRRORS_DIR`), and each run gets a checkout of its own under the worker's state
root: a clone of the mirror that borrows its objects (`git clone --shared`), detached at the automation's
`ref`, with `origin` set to the repository URL and the remote's branches as `origin/<branch>`. Branches and
commits a workflow makes stay in its checkout (`git checkout main` makes a local `main`); pushing to
`origin` needs the workflow's own credentials. A resumed attempt reuses its checkout as it is, because the
workflow's durable state may point into it, and the `auto.config` its first attempt loaded. For a private
https repository, bind a secret as `GIT_TOKEN` (or `GH_TOKEN`): fetches send it as an `Authorization`
header for that one command, and it is never stored in the mirror. A run's dirs are pruned
`AUTO_STATE_RETENTION` after the run ends.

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

## Run notifications

An automation can name one secret holding an http(s) webhook URL (a Slack incoming webhook works as it is) and
the server POSTs a JSON notification when a run of it ends `failed` or `interrupted` (including a run that fails
at claim, e.g. a missing bound secret):

- `notify` on the automation: `{ "secret": "SLACK_WEBHOOK", "on": ["failed", "interrupted"] }`; `on` must list
  at least one outcome and defaults to both, and `null` (or None in the form) turns notifications off. A
  `succeeded` or `cancelled` run never notifies.
- The body is `{ text, automation: { id, name }, run: { id, status, exitCode, error, result, attempt, finishedAt } }`.
  `text` is `auto: <automation> <status> — <run id>: <error or short result>`; Slack shows `text` and ignores the
  rest. `run.result` is the workflow's structured result (secret values already masked); the run's event is not sent.
- Every attempt is recorded as `sent`, or `failed` with the reason (missing secret, not an http(s) URL, the
  webhook's status or reason tag; never the webhook URL): `GET /api/notifications?automationId=&runId=&limit=`
  or `auto notifications list [--automation <id|name>] [--run <runId>] [--limit N]`.
- Delivery is at-least-once: a transport error or 5xx is retried, so the webhook may receive the same notification
  twice.
- The secret is marked used when a notification is attempted, and cannot be deleted while an automation's `notify`
  names it.

## Sentry trigger

An automation with a `sentry` trigger starts one run per Sentry issue. Sentry signs each webhook with
the integration's client secret; the hook checks `Sentry-Hook-Signature`, answers `202` with a `pending`
delivery at once (Sentry waits about a second), then reads the issue and its latest event from Sentry's
API, applies the trigger's filters and queues a run (`dedupeKey` `sentry:<issueId>`, so repeated webhooks
for an issue share it) or records why it did not. It acts on `issue` webhooks (`created`, and `unresolved`
of a regressed issue as a regression; an issue unresolved by hand is ignored) and on `event_alert` (an alert rule's notification); every other webhook is recorded as
`ignored` with the reason.

To set it up (the CLI way is in [`.pi/skills/auto/SKILL.md`](.pi/skills/auto/SKILL.md)):

1. Create the automation (UI: **New automation** → Trigger: Sentry; or `auto automations apply`) and note
   its id. Its filters: `on` (new issues, regressions), `projects` (globs such as `pat-*`),
   `environments`, `tags` (every key must match, any of its values), `levels`, `unhandledOnly`,
   `minEvents`. `baseUrl` is `https://sentry.io` unless set (a region, or a self-hosted Sentry).
2. In Sentry, **Settings → Developer Settings → Custom Integrations → Create New Integration → Internal
   Integration**: Webhook URL `https://<your server>/hooks/<automation id>`, under **Webhooks** check
   `issue`, and permissions **Issue & Event: Read & Write** (write lets a workflow comment back). Save.
3. Store the integration's **Client Secret** and a token it issues as auto secrets (UI **Secrets**, or
   `auto secrets set`), named as the trigger's `clientSecret` and `authToken` (e.g.
   `SENTRY_CLIENT_SECRET`, `SENTRY_AUTH_TOKEN`). Bind the token to the automation too if the workflow
   calls Sentry itself.
4. The automation's page waits for the first webhook and says when it arrives, or why it was refused.
   The **Deliveries** page (or `auto deliveries list`) shows each webhook: `accepted` with its run,
   `ignored` with the filter that said no (`levels: warning is not one of error, fatal`), `rejected` for
   a bad signature, `failed` when Sentry's API could not be read (replay it once fixed).

The run's `AUTO_EVENT` is `{ source: "sentry", issueId, shortId, project, url, environment, release,
tags, title, culprit, level }`.

## Schedule trigger

An automation with a `schedule` trigger runs on a cron schedule. Its trigger is
`{ kind: "schedule", cron: "0 3 * * *", timezone?: "Europe/Berlin" }`: `cron` is a 5-field
(minute hour day month weekday) or 6-field (with seconds) cron expression, and `timezone` is an optional IANA
timezone (default `UTC`). In the UI's **New automation** form, the **Schedule** trigger offers hourly, daily and
weekly times or a cron expression, and the preview beside it lists the **Next runs** (the next three fire times);
an invalid expression or timezone shows the parser's message instead. `auto automations get` prints the trigger as `schedule (<cron>, <timezone>)`.

- **One slot per tick.** Every 15 seconds on the self-hosted server (and every minute from a Cloudflare Cron
  Trigger; or `POST /api/schedule/tick` by hand) the scheduler claims each automation's latest due slot at or
  before now. A server that was down catches up with one late run for the latest missed slot, never a storm.
  Slots at or before the automation's `createdAt` (or the last edit of its schedule trigger) are skipped, so a
  new or edited automation does not fire for a moment before it existed.
- **Atomic claim.** The latest claimed slot is kept in `schedule_state`; a slot is claimed with one
  compare-and-advance statement, so two tickers never double-fire. A crash between claiming and recording the
  delivery loses that slot (at-most-once, never retried).
- **Deliveries and events.** Each claimed slot records a `schedule` delivery (`body`/`event` the
  `ScheduleEvent`, dedupe key `schedule:<scheduledFor>`) and queues a run through the automation's `dedupe`
  policy. A disabled automation records an `ignored` delivery (`automation is disabled`), no run, and still
  advances its slot. The run's `AUTO_EVENT` is
  `{ source: "schedule", scheduledFor, cron, timezone }` (`scheduledFor` is the slot, ISO UTC).
- **Hooks and replay.** `POST /hooks/:id` on a schedule automation is `401 HookRejected` (recorded `rejected`);
  `auto trigger` therefore fails for it. Use `auto automations run` or the UI's **Run now** to test the workflow,
  and `auto deliveries replay <dlv_…>` (or the Deliveries page) to run a stored schedule delivery again with its
  stored event, without claiming a slot.

## The `auto` CLI

`src/cli/` is a command-line client of the same API (for coding agents and people), plus a local runner
that needs no server. Run it with `bun run src/cli/main.ts …`, or compile the single binary agents install:

```sh
mise run cli:build    # → dist/auto (needs `bun` on the PATH at runtime: it loads auto.config.ts with it)
```

With `--json`, or whenever stdout is not a terminal, every command prints one JSON document on stdout
(`runs logs` prints one log chunk object per line, `run` prints the workflow's output on stderr). Errors
are `{ "error", "code" }` on stderr (a usage error too, as `UsageError`, with nothing on stdout). The
exit code means the same in every command:

| Exit | Meaning                                                                               |
| ---- | ------------------------------------------------------------------------------------- |
| 0    | Done; for `run` and `runs wait`, the run succeeded                                    |
| 1    | Failed: a run failed, a config is invalid, the server refused the request (409, 5xx)  |
| 2    | Usage: unknown command or flag, a missing argument, input that does not decode, a 400 |
| 3    | Not found: the automation, run, delivery or secret                                    |
| 4    | Unauthorized: no server configured, a bad admin token, or a hook's verification (401) |
| 5    | The run was cancelled or interrupted                                                  |
| 6    | The server could not be reached, did not answer in 15 s, or its answer did not decode |

| Command                                                                      | Does                                                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `login --url <server> [--token -]`                                           | Checks the token, saves the profile in `~/.config/auto/config.json` (0600)                                |
| `init <dir> [--auto-dir .auto] [--template http\|sentry-fix]`                | Scaffolds `auto.config.ts`, `workflow.ts`, `event.json`, `automation.json`                                |
| `validate <dir> [--auto-dir]`                                                | Loads and decodes `auto.config` with the executor's loader                                                |
| `run <dir> [--auto-dir] [--event <file\|->] [--env K=V]… [--secret NAME]…`   | Runs the workflow once, locally, through the executor's `executeRun`                                      |
| `dev <dir> [--auto-dir] [--event <file\|->] [--env K=V]… [--secret NAME]…`   | Runs locally, then watches and re-runs on changes; Ctrl-C stops it                                        |
| `automations list\|get <a>\|delete <a>`                                      | `<a>` is an id or a name                                                                                  |
| `automations apply -f <spec.json\|->`                                        | Creates or updates by name; `unchanged` when the spec already matches                                     |
| `automations secrets <a> [--add NAME]… [--remove NAME]…`                     | Changes which secrets the automation receives                                                             |
| `automations run <a> --event <file\|-> [--dedupe-key K]`                     | Runs it now past its trigger (a `manual` delivery); `K` dedupes the run                                   |
| `secrets list\|set NAME [--description]\|delete NAME`                        | `set` reads the value from stdin (a hidden prompt on a terminal)                                          |
| `trigger <a> --event <file\|-> [--secret-env VAR]`                           | Posts the body byte for byte; `$VAR` is its token or Sentry client secret; schedule triggers refuse hooks |
| `deliveries list [--automation] [--status] [--limit]\|get <id>\|replay <id>` | What came in to the hooks, and why it was accepted, ignored or rejected                                   |
| `notifications list [--automation] [--run] [--limit]`                        | Run notification attempts, newest first (`sent` or `failed` with reason)                                  |
| `runs list [--automation] [--status] [--limit]\|get\|cancel\|retry <id>`     |                                                                                                           |
| `runs logs <id> [-f] [--after <seq>]` / `runs wait <id>`                     | Follow logs until the run ends / wait and exit with its outcome                                           |
| `runs trace <id>`                                                            | Print the spans the workflow recorded, as a tree                                                          |
| `mcp`                                                                        | Serves the API as an MCP server over stdio (for coding agents)                                            |

`login --token -` reads the admin token from stdin, which keeps it out of shell history and `ps`; without
`--token` it uses `AUTO_TOKEN`, else asks on a terminal. `AUTO_URL` replaces the saved profile (and
`AUTO_TOKEN` its token); `--profile` or `AUTO_PROFILE` selects another one. `runs wait` and `runs logs -f`
ride out a few failed polls (no answer, a 5xx) before they give up. `apply`, `secrets set` and
`automations secrets` read, then write: they are not atomic against a concurrent change. `dev` runs until
interrupted: workflow output goes to stderr, each completed run prints one JSON object per line on stdout
(or the same summary fields on a terminal), and a change during a run stops that run before the next starts.
An automation spec is an `AutomationInput` whose `secrets` may be bare names:

```json
{
  "name": "hello",
  "repo": "examples/hello-auto",
  "env": [{ "key": "GREETING", "value": "hola" }],
  "secrets": ["GH_TOKEN"],
  "notify": { "secret": "SLACK_WEBHOOK", "on": ["failed", "interrupted"] }
}
```

Fields the spec leaves out get their defaults, so a spec describes the whole automation. The agent loop
(init → validate → run → secrets set → automations apply → trigger → runs wait/logs) is in
[`.pi/skills/auto/SKILL.md`](.pi/skills/auto/SKILL.md).

### MCP server

`auto mcp` serves the same API as a Model Context Protocol server over stdio, for coding agents (Claude
Code, Codex, pi). It uses the same login (or `AUTO_URL`/`AUTO_TOKEN`), reads newline-delimited JSON-RPC
2.0 from stdin, writes one compact JSON message per line to stdout (diagnostics go to stderr), and ends
at stdin EOF. An MCP client config:

```json
{
  "mcpServers": {
    "auto": { "command": "auto", "args": ["mcp"] }
  }
}
```

Its tools: `automations_list`, `automations_get` (by id or name), `automations_run` (by id or name, with
optional `event` and `dedupeKey`), `runs_list`, `runs_get` (including the run's `result`), `runs_logs`,
`runs_cancel`, `runs_retry`, `deliveries_list`, `deliveries_get`, `deliveries_replay`, `notifications_list`, and
`secrets_list` (metadata only). Unknown tools and arguments that do not decode are JSON-RPC `-32602`
errors; a tool call that fails against the API returns `isError: true` with `{ error, code }` text and
the server keeps serving. Requests are answered in order, so a slow tool call delays the next request
(including a following `ping`).

## Users and sign-in

By default the admin token is the only way in. To let other people sign in with their own account, set on the server:

| Variable                                             | Meaning                                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `AUTO_AUTH_SECRET`                                   | Turns user sign-in on; at least 32 characters (`openssl rand -hex 32`)                                  |
| `AUTO_ADMIN_TOKEN`, `AUTO_PUBLIC_URL`                | Required with it: the way in for the first owner, and where providers return                            |
| `AUTO_GOOGLE_CLIENT_ID`, `AUTO_GOOGLE_CLIENT_SECRET` | Sign in with Google; callback `$AUTO_PUBLIC_URL/api/auth/callback/google`                               |
| `AUTO_GITHUB_CLIENT_ID`, `AUTO_GITHUB_CLIENT_SECRET` | Sign in with GitHub; callback `$AUTO_PUBLIC_URL/api/auth/callback/github`                               |
| `AUTO_RESEND_API_KEY`, `AUTO_EMAIL_FROM`             | Invitation emails and sign-in links through Resend, e.g. `auto <auto@example.com>` on a verified domain |

Then log in with the admin token, open **Team** and invite yourself as an owner. Log out and sign in with that address.

Only invited addresses can sign up, and the provider must have verified them. The team shares everything on the
server: every member can use, and so run code with, every secret. Admins and owners also manage the team. Without
Resend nobody is emailed: send people the server's address yourself. The CLI and CI keep using the admin token. The
rules are in [the contract](docs/plans/contract.md#team-and-sign-in-srcdomainteamts).

## Layout

| Path                       | What                                                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/`              | Effect Schema contracts: `Automation`, `Trigger`, `Secret`, `Delivery`, `Run`, `Team`, executor protocol, ids                                      |
| `src/core/`                | Services (`Automations`, `Secrets`, `Runs`, `RunQueue`, `Deliveries`, `Notifier`), scheduler, store contracts, memory stores                       |
| `src/http/`, `src/api.ts`  | Portable Effect HTTP routes, one module per resource, and the error → status mapping                                                               |
| `src/executor/`            | The executor worker: pull loop, workspace (local dir or mirror + checkout), process/container runtimes                                             |
| `src/platform/d1/`         | The stores' SQL over D1's statement API; `node:sqlite` driver and boot migrations for SQLite                                                       |
| `src/platform/signIn/`     | User sign-in with Better Auth, shared by both hosts                                                                                                |
| `src/platform/cloudflare/` | Alchemy stack: D1, API Worker (`waitUntil` background), Website edge, dev executor                                                                 |
| `src/platform/bun/`        | Self-hosted Bun server: API + built UI, SQLite, background fibers, lease-expiry timer                                                              |
| `src/client/`              | `AutoClient`: the typed API client over `effect/http` `HttpClient`, shared by the UI and the CLI                                                   |
| `src/cli/`                 | The `auto` CLI (Effect CLI): commands in `commands/`, local runs on the executor's modules                                                         |
| `src/ui/`                  | Effect UI app: automations and their form, runs with live logs, secrets, deliveries, login                                                         |
| `packages/sdk/`            | `@auto/sdk` — `defineConfig`, the config schema, `runContext()`, `step()`, and the Effect helpers `runWorkflow()`/`stepEffect()`/`WorkflowContext` |
| `packages/sandbox*`        | Kept sandbox runtime seam (`SandboxRuntime`, in-process and Kubernetes implementations)                                                            |
| `migrations/`              | SQL migrations (applied by Alchemy to D1, and by the Bun server to SQLite at boot)                                                                 |
| `test/`                    | Integration tests: the Alchemy dev stack, and the self-hosted server + worker, each running a workflow                                             |
| `deploy/vm/`               | Single-VM deployment: compose (server, worker, Caddy), `.env.example`, runbook; image from `Dockerfile`                                            |
| `e2e/`                     | Playwright tests over the built UI and the in-process API                                                                                          |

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
| `AUTO_AUTH_SECRET` …  | User sign-in, see [Users and sign-in](#users-and-sign-in); unset = off                     |
| `AUTO_LEASE_MS`       | Run lease length, 3000..3600000 (default 60000); workers heartbeat every third of it       |

| Executor worker         | Meaning                                                                        |
| ----------------------- | ------------------------------------------------------------------------------ |
| `AUTO_URL`              | The server to pull from (required)                                             |
| `AUTO_EXECUTOR_TOKEN`   | Sent as the bearer token                                                       |
| `AUTO_WORKER_ID`        | Default `<hostname>-<pid>`                                                     |
| `AUTO_WORKER_SLOTS`     | Runs at once, 1..64 (default 2)                                                |
| `AUTO_STATE_ROOT`       | Parent of each run's `AUTO_STATE_DIR` and `checkouts/` (default `.auto-state`) |
| `AUTO_MIRRORS_DIR`      | One bare git mirror per repository URL (default `<AUTO_STATE_ROOT>/mirrors`)   |
| `AUTO_STATE_RETENTION`  | How long a finished run's dirs are kept, at least `1 day` (default `7 days`)   |
| `AUTO_PORT_RANGE_START` | Slot `n` gets `AUTO_PORT_BASE = start + n × 100`, 1..59136 (default 20000)     |
| `AUTO_POLL_INTERVAL`    | Claim interval, e.g. `500 millis` (default `1 second`)                         |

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
even when no worker is claiming, and the schedule ticker runs every 15 seconds. To run it on a VM with Docker
and automatic TLS, see
[`deploy/vm/README.md`](deploy/vm/README.md).

## Design notes

- **Runtime is declared, never inferred.** `runtime` is required in `auto.config.ts`; the platform never
  guesses a tier from the repository contents.
- **No SDK required.** The platform contract is a process: event in via env, logs out via stdout/stderr,
  outcome via exit code, and an optional structured result in `$AUTO_STATE_DIR/result.json`. Durable work
  keeps its state in `AUTO_STATE_DIR` and resumes on the next attempt.
- **Workers pull.** The server never calls an executor; any number of workers claim runs over HTTP, and a
  run whose worker disappears is requeued when its lease expires.
- **Every hook request is a delivery.** Accepted, ignored, rejected or failed, it is recorded with the
  reason, so a trigger can be debugged and replayed.
