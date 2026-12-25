---
name: auto
description: Drive an auto server with the `auto` CLI. Use when writing or debugging a workflow in a `.auto` folder, registering an automation or its secrets, firing a trigger, or reading a run's logs.
---

# auto CLI

`auto` is a typed client of the auto API plus a local runner. It prints one JSON document on stdout when
stdout is not a terminal (log streams print one JSON object per line), errors as `{ "error", "code" }` on
stderr, and exits with a code that means the same in every command:

| Exit | Meaning                                                                                |
| ---- | -------------------------------------------------------------------------------------- |
| 0    | done; for `run` and `runs wait`, the run succeeded                                     |
| 1    | failed: a run failed, a config is invalid, the server refused (409)                    |
| 2    | usage: bad flag or argument, input that does not decode, a 400                         |
| 3    | not found: automation, run, delivery or secret                                         |
| 4    | unauthorized: not logged in, a bad token, or a hook verification 401                   |
| 5    | the run was cancelled or interrupted                                                   |
| 6    | the server is unreachable, silent for 15 s, or answered something that does not decode |

A command group without a subcommand (`auto runs`) is a usage error (2). Run it as `auto` (the binary from `mise run cli:build`, at `dist/auto`) or `bun run src/cli/main.ts` in
this repository. `auto <command> --help` lists every flag.

## Connect

```sh
printf %s "$AUTO_ADMIN_TOKEN" | auto login --url https://auto.example.com --token -   # saves ~/.config/auto/config.json
```

Done when `login` exits 0. Never put the token itself on the command line: `--token -` reads it from
stdin (or set `AUTO_TOKEN`). `AUTO_URL` replaces the saved profile and `AUTO_TOKEN` its token; `--profile`
picks another saved one. Skip this step for `init`, `validate`, `run` and `dev`: they need no server. A
command that does need one resolves the connection before it reads its own input, so while logged out it
exits 4 before it would report a bad flag value or file (2).

## The loop

Each step ends on its exit code. Go to the next step only on 0; on anything else, read stderr, fix, and
repeat the step.

1. **Scaffold**: `auto init <repo> [--auto-dir .auto/<name>] [--template http|sentry-fix]` writes
   `auto.config.ts`, `workflow.ts`, a sample `event.json` and an `automation.json` spec into
   `<repo>/<auto-dir>` (and `sentry-webhook.json` for `sentry-fix`). Existing files are kept.
2. **Validate**: `auto validate <repo> [--auto-dir …]` loads the config exactly as the executor does. A
   `warnings` entry means the executor cannot run that `runtime` yet.
3. **Run locally**: `auto run <repo> [--auto-dir …] --event <repo>/<auto-dir>/event.json` runs the workflow
   once with the executor's env contract (`AUTO_EVENT`, `AUTO_RUN_ID`, `AUTO_STATE_DIR`, …). Pass plain env
   with `--env KEY=VALUE` and secrets with `--secret NAME` (taken from `$NAME`, masked as `***`). The
   workflow's output is on stderr; stdout is `{ runId, status, exitCode, error, result, stateDir }` (`result`
   is the JSON the workflow wrote to `$AUTO_STATE_DIR/result.json`, or `null`). Iterate here
   until it exits 0. Work that must not repeat when a lost run resumes on a later attempt can use
   `step(name, schema, fn)` from `@auto/sdk`, which saves the schema-encoded JSON result in
   `$AUTO_STATE_DIR/steps/<name>.json` and returns the schema's decoded value thereafter; an Effect
   workflow uses `runWorkflow`/`stepEffect` instead (see **An Effect workflow** below).
4. **Secrets**: `printf %s "$VALUE" | auto secrets set NAME` for every secret the spec names (bindings,
   the trigger's `tokenSecret`, `clientSecret`, `authToken`, and `notify.secret`). Values are never printed
   back.
5. **Register**: `auto automations apply -f <repo>/<auto-dir>/automation.json`. The spec is an automation
   input whose `secrets` may be bare names (`["GH_TOKEN", { "secret": "X", "env": "Y" }]`); fields it leaves
   out get their defaults. `action` is `created`, `updated` or `unchanged`, so rerunning is safe. Its `repo`
   is resolved on the executor's machine: a path relative to the worker's cwd, or a git URL. To be notified
   when a run ends `failed` or `interrupted`, set `notify` to `{ "secret": "SLACK_WEBHOOK", "on": ["failed", "interrupted"] }`
   (the secret is an http(s) webhook URL, e.g. a Slack incoming webhook; `on` lists at least one outcome and
   defaults to both; `null` is off).
   `auto notifications list [--automation <a>] [--run <run_…>] [--limit N]` shows every attempt (`sent`, or
   `failed` with the reason).
6. **Fire**: `auto trigger <automation> --event <file>` posts the body byte for byte and prints the
   delivery and the queued run. When the trigger has a secret, add `--secret-env VAR` with its value in
   `$VAR`: an `http` trigger's `tokenSecret` is sent as `X-Auto-Token`; a Sentry trigger's client secret
   signs the body as Sentry does (as an `issue` webhook). A Sentry hook answers `pending` with no run: it
   is evaluated after the answer, so read the outcome with `auto deliveries get <dlv_…>`. To re-evaluate
   a body already received: `auto deliveries replay <dlv_…>`. A `schedule` automation has no hook:
   `auto trigger` fails with `401 HookRejected`; run it with `auto automations run` or wait for its slot.
7. **Watch**: `auto runs wait <run_…>` (exit code = outcome), then `auto runs logs <run_…>`; or
   `auto runs logs <run_…> -f` to stream until the run ends. `auto runs trace <run_…>` prints its spans (what ran
   inside what, how long, what failed; model and tool calls for an agent). Done when `runs wait` exits 0. When it does not,
   `auto notifications list --run <run_…>` shows whether the automation's webhook was notified.

While editing a workflow, `auto dev <repo> [--auto-dir …] --event <repo>/<auto-dir>/event.json` is the
optional iteration command. It takes the same flags as `run` and needs no server: it runs once, watches
the repository and re-runs on every save, interrupting a run still in flight; Ctrl-C stops it. Workflow
output goes to stderr, and each completed run prints `{ runId, status, exitCode, error, result, stateDir }`
on stdout (one JSON object per line when not a terminal).

## A Sentry automation

1. `auto init <repo> --auto-dir .auto/sentry-fix --template sentry-fix`, then edit its `automation.json`:
   `trigger.filters` (`on`, `projects` globs, `environments`, `tags`, `levels`, `unhandledOnly`,
   `minEvents`; a filter left out matches everything) and `trigger.baseUrl` (default `https://sentry.io`;
   a region such as `https://de.sentry.io`, or a stand-in server when testing).
2. In Sentry: Settings → Developer Settings → Custom Integrations → Create New Integration → Internal
   Integration. Webhook URL `https://<server>/hooks/<automation id>`; under Webhooks check `issue`;
   permissions Issue & Event: Read & Write. Save, then copy the Client Secret and create a token.
3. `printf %s "$CLIENT_SECRET" | auto secrets set SENTRY_CLIENT_SECRET` and
   `printf %s "$TOKEN" | auto secrets set SENTRY_AUTH_TOKEN` (the names the spec's trigger uses), then
   `auto automations apply -f …/automation.json`. Get the id for the webhook URL from its output.
4. Test without Sentry: `SENTRY_CLIENT_SECRET=… auto trigger <automation> --event …/sentry-webhook.json
   --secret-env SENTRY_CLIENT_SECRET` (the sample's issue id must exist in your Sentry), then
   `auto deliveries list --automation <automation>`: `accepted` with a `runId`, or `ignored` with the
   filter that said no (`levels: warning is not one of error, fatal`), or `failed` with Sentry's answer
   (a 401 or 404 there means the token or the issue id; fix it and `auto deliveries replay <dlv_…>`).
   Repeated webhooks for one issue share one run (`dedupeKey` `sentry:<issueId>`).
5. Rerun the fix for one issue by hand, past the signature and the filters: `auto automations run
   <automation> --event …/event.json --dedupe-key sentry:<issueId>`. The event is the run's `AUTO_EVENT`
   as is, in the shape below: the template's `event.json`, or an edited copy of an earlier run's event
   (`auto runs get <run>`). Under the automation's `dedupe` policy the key makes it share a run already
   going for that issue.

The run's `AUTO_EVENT` is `{ source: "sentry", issueId, shortId, project, url, environment, release, tags,
title, culprit, level }`.

## An Effect workflow

Write the workflow as an Effect program and run it with `runWorkflow(program)` from `@auto/sdk`:
`const context = yield* WorkflowContext` is the run context (`runId`, `attempt`, `automationName`, `event`,
`stateDir`, …), `stepEffect(name, schema?, effect)` checkpoints a unit of work in
`$AUTO_STATE_DIR/steps/<name>.json` (with an `auto.step.<name>` span; the state dir comes from options, the
`WorkflowContext`, or `AUTO_STATE_DIR`) and returns the saved value on a resumed attempt, and the value the
program returns is written to `$AUTO_STATE_DIR/result.json` (and shown as `result` by `auto run`).
`Effect.withSpan`, `Effect.log` and `Metric` come free. See `examples/effect-auto/.auto/workflow.ts`; run it
with `auto run examples/effect-auto`.

Every span shows on the run page and in `auto runs trace`, with nothing to configure. A workflow without Effect
uses `trace(name, options?, fn)` from `@auto/sdk`; any other program appends OTLP/JSON lines to `$AUTO_TRACE_FILE`.
Give an agent's spans `gen_ai.*` attributes (`gen_ai.operation.name` `invoke_agent` / `chat` / `execute_tool`) to
have them shown as model and tool calls: see `examples/agent-auto` (`.auto` with Effect, `.auto-node` without).

To also export traces, metrics and logs to an OTLP collector, set the standard variables in the automation's env
(or `--env` for `auto run`): `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` plus
`OTEL_TRACES_EXPORTER=otlp`, `OTEL_METRICS_EXPORTER=otlp` and/or `OTEL_LOGS_EXPORTER=otlp` (each signal
exports only when its own exporter variable includes `otlp`), optionally `OTEL_SERVICE_NAME` and
`OTEL_EXPORTER_OTLP_HEADERS`. `OTEL_SERVICE_NAME` is the `service.name` env knob (blank uses `auto-workflow`;
`options.serviceName` overrides it; `OTEL_RESOURCE_ATTRIBUTES`' `service.name` is overridden by the SDK). A
malformed `OTEL_*` tuning variable (e.g. `OTEL_EXPORTER_OTLP_TIMEOUT=5s`) disables export with a warning
rather than failing the run, and flushes are bounded to 3 s so a hung collector cannot stall a workflow. A
local collector is `docker run --rm -p 4318:4318 -p 16686:16686 jaegertracing/all-in-one`; open
http://localhost:16686. `auto` stores the spans, not metrics or OTLP logs. Resource attributes carry `auto.run_id`,
`auto.automation_id`, `auto.automation_name` and `auto.attempt`. OTLP export bypasses the worker's secret
masking: never log secrets.

## A schedule automation

Set the spec's trigger to `{ "kind": "schedule", "cron": "0 3 * * *", "timezone": "Europe/Berlin" }` (a
5-field cron expression; `timezone` is an optional IANA timezone, default `UTC`). The UI form offers the same
fields under the **Schedule** trigger with a live **Next runs** preview. The server's schedule ticker (every 15 s on
the self-hosted server, every minute on Cloudflare; `POST /api/schedule/tick` for one pass by hand) claims each
automation's latest due slot and queues a run with `AUTO_EVENT` `{ source: "schedule", scheduledFor, cron,
timezone }`. A disabled automation records an `ignored` delivery and still advances its slot. `auto automations
get <automation>` shows `schedule (cron, timezone)`. To rerun a stored schedule delivery, use
`auto deliveries replay <dlv_…>`; to test the workflow now, use `auto automations run`.

## MCP

`auto mcp` serves the same API as a Model Context Protocol server over stdio, with the same login (or
`AUTO_URL`/`AUTO_TOKEN`). Point an MCP client at
`{"mcpServers":{"auto":{"command":"auto","args":["mcp"]}}}`. Its tools are `automations_list`,
`automations_get` (id or name), `automations_run` (id or name, optional `event` and `dedupeKey`),
`runs_list`, `runs_get` (with the run's `result`), `runs_logs`, `runs_cancel`, `runs_retry`,
`deliveries_list`, `deliveries_get`, `deliveries_replay`, `notifications_list` and `secrets_list` (metadata
only). An unknown
tool or arguments that do not decode is a JSON-RPC `-32602` error; a tool call that fails against the
API returns `isError: true` with `{ error, code }` text. Requests are answered in order, so a slow call
delays a following request; the server keeps serving.

## When a step fails

- The run failed (`runs wait` → 1): `auto runs logs <run>`; lines from the executor itself have
  `stream: "system"` (checkout, setup, missing secret, timeout). Fix, `apply` again if the spec changed, then
  `auto runs retry <run>` or trigger again.
- No run was queued: `auto deliveries list --automation <name>` shows each request's `status` and `reason`
  (`ignored` by a filter or a disabled automation, `rejected` by a token or signature, `failed`).
- Rebinding secrets without editing the spec: `auto automations secrets <automation> --add NAME --remove NAME`.
- Cleanup: `auto automations delete <automation>` (cancels its queued runs), `auto secrets delete NAME`
  (refused, exit 1, while an automation uses it).
