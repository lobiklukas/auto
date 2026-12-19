# Competitive landscape and product directions

Research date: 2026-12-19. Competitor facts come from the official pages cited inline (Exa/Parallel search
was rate-limited, so a few positions are stated from general knowledge and marked as such). The `auto`
inventory comes from reading this repository.

## The one-paragraph read

`auto` is a small, self-hostable, repo-native automation runner: an event comes in, a TypeScript workflow in
the repository's `.auto/` folder runs with a process contract (env in, stdout/stderr out, exit code,
`AUTO_STATE_DIR` for durable state), and every delivery and run is recorded. The durable-workflow market
(Trigger.dev, Inngest, Hatchet, Temporal, Windmill) is crowded and funded, and the AI-autofix market
(Sentry Seer, CodeRabbit, Devin) is crowding the Sentry-to-PR niche the `sentry-autofix` plan targets. What
nobody has copied is `auto`'s combination: **no SDK to adopt, no Postgres/Redis/ClickHouse to operate, the
workflow is a folder in your repo, and the worker is a pull-based process you can put on any box**.
The wedge is not "another durable workflow engine". It is "the CI for work that is not a pull request, for
teams that want to own the runner" — and, second, the agent-native runner where a webhook, an agent's
`auto` CLI and a human approval are all the same kind of run.

The product's own principles (status first, show the real thing, one action per moment, dense but calm) and
guardrails (one SQL schema for both hosts, no casts, process contract) are a good filter: most feature
ideas below are worth doing only if they keep the surface small.

## Where auto is today (from the code)

What exists and works:

- Automations (repo or local path, `autoDir`, `ref`, env, secret bindings, `concurrency`, `maxAttempts`,
  `dedupe`, `enabled`), CRUD plus PATCH.
- Triggers: `http` (optional token secret) and `sentry` (signature check, async evaluation, filters, per-issue
  dedupe). Every request becomes a **delivery** with a reason and can be **replayed**.
- Runs: `queued → running → succeeded | failed | cancelled` (plus `interrupted`), attempts, lease expiry,
  chunked logs (`GET /api/runs/:id/logs?after=`), cancel, retry, manual run past the trigger.
- Executor: pull loop, worker slots, bare mirror + `git clone --shared` checkout kept across attempts,
  `process` and `container` runtimes (dockerfile by content hash, cache volumes, resources, `docker: true`
  with label/compose cleanup), janitor, retention.
- Secrets: shared, AES-GCM at rest, masked in logs, `usedBy` protection.
- Two hosts: Cloudflare (D1 + Workers) and self-hosted Bun + SQLite, same stores SQL.
- First-class **CLI** (`src/cli`) with stable JSON and exit codes, plus a skill for coding agents.

What is conspicuously missing against the products below:

| Area                                     | Today in auto                                                  | Who has it                                                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedules / cron                         | none (`Trigger` is `http \| sentry` only)                      | Trigger.dev, Inngest, Windmill, n8n, Hatchet, GitHub Actions, every workflow tool                                                                                     |
| Outbound notifications                   | none (only the UI shows runs)                                  | Trigger.dev alerts, Hatchet alerting, Blacksmith PR comments, Windmill                                                                                                |
| Structured run result / artifacts        | stdout/stderr only                                             | Trigger.dev runs/outputs, Inngest return values, GitHub Actions artifacts                                                                                             |
| Step-level durability, waits, fan-out    | whole-process retry only (`AUTO_STATE_DIR` + `maxAttempts`)    | Trigger.dev waitpoints/queues, Inngest `step.*`, Temporal, Hatchet                                                                                                    |
| Global concurrency / priority / fairness | per-automation `concurrency` + worker slots; global FIFO claim | Trigger.dev queues/global limits, Temporal task queues                                                                                                                |
| Pause for a human                        | none                                                           | Trigger.dev waitpoints, Inngest `waitForSignal`, GitHub Environments                                                                                                  |
| Cost / usage / caps                      | none                                                           | Trigger.dev compute pricing + budgets, Inngest sandbox pricing                                                                                                        |
| Worker tags / capabilities               | worker runs any claimed run                                    | Hatchet/GitHub labels, Windmill dedicated workers, RunsOn/Blacksmith runners                                                                                          |
| Fewer than 3+ services to self-host      | **auto**: one Bun binary + SQLite file (+ Docker)              | Trigger.dev (webapp, supervisor, ClickHouse, Postgres, Redis…), Inngest (event API, stream, executor), Hatchet (Postgres + RabbitMQ optional), Temporal (server + DB) |
| No SDK / no DSL lock-in                  | **auto**: plain process contract, opt-in `@auto/sdk`           | Trigger.dev (SDK + `src/trigger`), Inngest (SDK + step memoization), Temporal (deterministic replay), Windmill (code steps)                                           |
| Events checked and replayable            | **auto**: deliveries with reasons + replay                     | Trigger.dev webhooks/waiters; Inngest event history; others weaker                                                                                                    |
| CLI-first for agents                     | **auto**: JSON-by-default CLI, exit codes, skill               | Trigger.dev now ships skills + MCP; CodeRabbit/Devin are products, not runners                                                                                        |

## The landscape, briefly

### Durable workflow / background-job engines (the closest category)

- **Trigger.dev** — Apache-2.0 core, TypeScript, v4 SDK. Free $0 with $5 credits and 20 concurrent runs,
  Hobby $10, Pro $50 with 200+ concurrent runs, then per-second compute (Small 1x $0.0000338/s, Medium 1x
  $0.0000850/s) plus $0.000025 per run invocation. No maximum run duration by default; checkpointed waits
  are not billed. Has tasks, retries, queues, `maxDuration`, machines, webhooks (hosted, verified),
  `waitpoint`s for human approval, scheduled tasks, realtime streams, `chat.agent`, prompt versioning, AI
  observability (AI SDK calls only), TRQL querying and dashboards, atomic versioned deploys with preview
  branches, MCP server and agent skills. Self-hosting exists but is a multi-service deployment (webapp,
  supervisor, database, migrations, buffered-task docs). <https://trigger.dev/pricing>,
  <https://docs.trigger.dev/introduction>, <https://trigger.dev/docs/self-hosting/overview.md>
- **Inngest** — event-driven durable functions in TS/Python/Go. Its model is `step.run`, `step.sleep`,
  `step.sleepUntil`, `step.waitForEvent`, `step.waitForSignal`, `step.subscribe`, `step.invoke`,
  `step.sendEvent`, `defer`, parallel steps, `group.experiment`; step results are memoized so a retry does
  not re-run earlier steps. Limits: 1,000 steps, 4 MiB per step result, 32 MiB run state, up to 2 h per
  step, sleeps up to a year (function run length Free 30 d / Pro 90 d / Business 366 d). Pricing bills
  sandboxes and compute per second; self-hosting came in 1.0 and is not guaranteed support.
  <https://www.inngest.com/docs/features/inngest-functions/steps-workflows>,
  <https://www.inngest.com/pricing>, <https://www.inngest.com/docs/self-hosting>
- **Temporal** — durable execution with replayable deterministic workflows; Temporal Cloud charges per
  Action, storage and support with $150 free credits. Powerful, heavyweight to self-host; "workflows as
  code with replay constraints" is the anti-thesis of auto's process contract.
  <https://temporal.io/pricing>
- **Hatchet** — MIT-licensed orchestration engine on Postgres (+ optional RabbitMQ), workers connect from
  your own infrastructure; Python/TS/Go/Ruby; queues, retries, alerting, monitoring. Self-host with a
  single `hatchet-lite` image for dev/low throughput or compose/Helm for production.
  <https://hatchet.run/>, <https://docs.hatchet.run/self-hosting>
- **Windmill** — AGPLv3, code-first (TS/Python/Go/Bash/C#/SQL/Rust/Ruby/R), self-host on Docker/Helm,
  webhooks, scheduler, git sync, dedicated workers, auto-generated UIs, AI sessions; explicitly positions
  itself against n8n, Temporal, Airflow, Prefect, Kestra, Retool. n8n is source-available (Sustainable Use
  License, not OSI) with a visual canvas and 2,000+ integrations. Windmill also markets "Pipedream
  Workflows stops running on March 31, 2027" as a migration opening.
  <https://windmill.dev/docs/intro>, <https://www.windmill.dev/docs/compared_to/pipedream_alternatives>
- **Prefect, Airflow, Kestra** — data/declarative orchestrators; different buyer (data engineering), large
  surface, not repo-first developer automations.

**Read:** the engine features (steps, waits, queues, human approval, result values) are table stakes in
this category. `auto` is behind on feature breadth and ahead on deployment simplicity and contract
simplicity. Competing head-on on "durable functions in your codebase" is a losing fight; competing on
"events → a process in a repo, on your own box, with zero services" is defensible.

### CI runners / compute (the adjacent market auto's executor looks like)

- **GitHub Actions** — hosted jobs up to 6 h, self-hosted up to 5 days, 24 h queue, 500 KB workflow file;
  hosted concurrency by plan (Free 20 jobs, Pro 40, Team 60, Enterprise 500); Docker Hub rate limits apply
  to self-hosted pulls. In Dec 2025 GitHub floated charging for self-hosted runners and backpedaled after
  backlash; the episode made "own your runner" a live conversation.
  <https://docs.github.com/en/actions/reference/limits>,
  <https://dev.to/r0bbie/alternatives-to-github-actions-for-self-hosted-runners-5eaj>
- **Blacksmith, Depot, RunsOn, Ubicloud** — faster/cheaper GitHub Actions runners, caches, Docker layer
  caching; Blacksmith reports a $1B-valuation Series C, 12,000+ orgs, 150M+ jobs/week and now ships a
  console ("GitHub Actions, but actually observable"), inline test-failure PR comments.
  <https://blacksmith.sh/>, <https://runs-on.com/alternatives-to/github-actions-runners/>
- **Dagger, Buildkite, Semaphore** — container-native CI; Buildkite sells hybrid self-hosted orchestration.

**Read:** the pain being sold here is cost, speed, observability and "owning the runner". `auto`'s
executor is already a self-hosted runner with Docker isolation and durable checkouts. It just only runs
repo automations, not CI jobs.

### AI coding / autofix (the demand driver the Sentry plan plugs into)

- **Sentry Seer / autofix** and Sentry's Agents/MCP direction — analyses issues, suggests root cause and
  opens fix PRs; the incumbent owns the issue stream `auto`'s Sentry trigger already receives.
- **CodeRabbit** — "trust layer for agentic software development": review, triage, explain, **verify**
  (test PRs against a running app in an isolated sandbox), secure, and a cloud coding agent that turns
  findings into commits/stacked PRs; GitHub/GitLab/Azure/Bitbucket, Slack, CLI. <https://docs.coderabbit.ai/>
- **Devin** — autonomous coding agent, Teams $80/mo (shared credits up to 100 members), Pro $20, Max
  $200; cloud agents, concurrent sessions, SSO/SCIM, VPC deploy. <https://devin.ai/pricing>
- **Triggers' own agent turn** — Trigger.dev's `chat.agent`, approvals, Slack/Linear agents show the
  "workflow engine" and "agent runtime" categories converging.

**Read:** the durable-runner + agent-workflow niche is real and the window is open, but the differentiator
will be operational trust (isolation, approvals, caps, audit, artifacts) rather than the agent loop itself.

## Suggested directions

Ordered by (value to the stated user) ÷ (cost and surface added). Each keeps the current boundaries.

### Direction 1 — "The CI for everything that is not a pull request" (do first)

Make `auto` the obvious home for scheduled and event-driven repo work that a team would otherwise wedge
into GitHub Actions cron or a lonely n8n box. This is the smallest set of features that turns today's
"webhook runner" into "automation orchestrator" and every one of them fits the existing run model.

1. **`schedule` trigger (cron).** A new `Trigger` kind `{ kind: "schedule", cron, timezone }` with an
   internal ticker (Bun server: fiber; Cloudflare: a Queue/cron trigger; tests: injected clock). Fires
   through the same delivery path (a `schedule` delivery source, `dedupeKey` derived from the slot, so a
   missed slot can be replayed and a duplicate tick shares a run). UI: cron helper with next-fire times.
   Why: the single loudest gap against every competitor; nearly free given deliveries + dedupe.
2. **Failure and missed-schedule notifications.** An `notifications` field on an automation (or a
   per-user rule): on `failed`, `interrupted`, `schedule missed`, `duration > N`, send to an outbound
   HTTPS webhook (Slack/Discord/Mattermost compatible), with a per-rule cooldown and a delivery record
   (the same `Delivery` shape, status `sent`/`failed` with reason, replayable). This is "status first"
   applied to the person who is not looking at the dashboard, and every competitor has an alert story.
3. **Structured run result and artifacts.** Let a run report `AUTO_RESULT` (a JSON file written to
   `$AUTO_STATE_DIR/result.json`, or a final `::auto-result::` line) and upload files from
   `$AUTO_STATE_DIR/artifacts/` as artifacts (listed per run, downloadable via API/CLI, with a size cap
   and retention). Runs become queryable by result fields (e.g. "PR URL", "issues fixed", "cost"). This
   unlocks downstream automations ("on success, publish"), the UI, and agent workflows that must return
   data, without adding an SDK.
4. **`worker` capabilities/labels + a per-automation `runsOn`.** A worker advertises tags (`docker`,
   `arm`, `gpu`, an office box); an automation can require a label; claim skips runs no current worker can
   serve and marks them in the UI ("waiting for a worker with `gpu`"). Gives machines a reason to exist
   for a team, mirrors Hatchet labels/Blacksmith runners, and is a small change to `claim`.
5. **Global concurrency and a priority queue.** A server setting `AUTO_MAX_CONCURRENT_RUNS` plus optional
   per-automation `priority` and "max queue age" (drop or notify). Today a burst on one automation can
   starve another only via per-automation concurrency; a global cap is what an operator with a VM needs.

### Direction 2 — "The agent-native runner" (the strategic bet the sentry plan already makes)

The `sentry-autofix` plan assumes `auto` can host long, expensive, stateful agent runs. The engine gaps
between the plan and today's code are: waiting on a human, waiting for an external event, durable steps
that do not re-run, and cost caps. Build them as contract changes that do not require an SDK:

6. **Waiting states: `waiting` run status + `auto waits`.** The workflow calls a small `auto` helper
   (`auto wait <token> --timeout 2h`, shipped as a CLI the container already has, or a file protocol in
   `$AUTO_STATE_DIR`) which makes the executor finish the attempt as `waiting`, a token to resume the run
   is stored, and `POST /api/runs/:id/resume` (or an incoming webhook with the token) re-queues it on the
   same state dir with the same attempt budget. A waiting run does not hold a container or a slot. Then
   human-in-the-loop approval and "continue when the PR is merged / Stripe confirms" are both just a wait
   plus a resume. This is Trigger.dev's waitpoint and Inngest's `waitForEvent` for the process contract.
7. **Steps: a tiny file-journal convention opt-in in `@auto/sdk`.** `step("name", fn)` writes
   `$AUTO_STATE_DIR/steps/<name>.json` and returns the stored result on a retry, so a resumed attempt
   skips finished work; `auto run` prints the step timeline, the API exposes it, the UI renders it
   (`✓ triage 1.4s · ✓ reproduce 3m · ✗ fix`). No deterministic replay, no rewrite of the workflow — it
   is a checkpoint helper, not an engine, and a workflow with no SDK still works. This closes most of
   the perceived gap to Inngest/Temporal for agents while staying honest about not being them.
8. **Budgets and caps.** Per-automation `limits`: wall-clock, max attempts (exists), max concurrent
   (exists), and optional `maxCost`/`maxTokens` that a workflow reports through the result file; the
   executor kills a run that exceeds its wall clock, and the operator sees usage per automation/run
   (duration × slots, container minutes). Needed before agents run unattended on a shared VM.
9. **More triggers, same handler shape: `github`, `schedule` (above), and generic `webhook` with HMAC.**
   GitHub (`issues`, `pull_request`, `push`, `workflow_run` with a secret) is what turns "Sentry fix"
   into "a failing check → an agent run". GitHub's own `workflow_dispatch`/`repository_dispatch` is the
   incumbent to displace, and the deliveries page already models the debugging story.
10. **Workflow `dev` loop.** `auto dev` (watch the `.auto` folder, run on save with the last event,
    stream a readable local timeline) and a **local dashboard** served by the CLI, so a workflow author
    iterates without a server or a deploy. Trigger.dev's selling point is its local dev; `auto` has
    `auto run` but no loop. Cheap and high-leverage for adoption.
11. **An MCP server (`auto mcp`) over the CLI/client.** Expose list/search runs, read logs, trigger,
    replay delivery, set secrets, cancel/retry. Trigger.dev ships skills + an MCP server; `auto` already
    has a CLI an agent can use, so an MCP wrapper is mostly plumbing and makes `auto` the tool an agent
    reaches for to run work that outlives its context window.

### Direction 3 — Trust, teams and operations (what sells self-hosted into a team)

12. **Environments.** `dev` / `prod` automations or a `target` on `run`, with a per-automation
    environment selector and secrets per environment; preview branches is the Trigger.dev analogue.
    Simplest version: an automation has `env` (name) and secrets are `(name, env)`.
13. **Permissioning and audit.** Today there is one admin token and a session cookie. A team needs at
    least `reader` / `operator` (trigger, cancel, retry) / `admin` (automations, secrets) and an audit
    log of who did what (reuse the delivery record idea). SSO/RBAC is a later sale, not the first step.
14. **Batch/fan-out helper and run search.** `POST /api/automations/:id/runs` with `events: [...]`
    (Trigger.dev `batchTrigger`), and server-side run search by status, automation, time, result field,
    and full-text log search ("find the run where that error appeared"). The overview's numbers today are
    computed in the browser from the newest runs; a small aggregate query makes them truthful at scale.
15. **Observability out.** Optional OpenTelemetry spans (run, attempt, step) exported over OTLP, a
    Prometheus `/metrics` endpoint (queued, running, duration histogram, failures), and log drain. A
    self-hosted tool is judged by how it fits the ops stack it lands in.

### Direction 4 — Compute breadth (later, only with demand)

16. **More runtimes: `sandbox` (the `packages/sandbox*` seam) and a firecracker/microVM or Kubernetes
    job adapter; network policy and egress allowlists on container runs.** The guardrails today are
    explicit that isolation is files/processes, not the network, and that the Docker socket is root.
    Competitors sell isolation. Real egress restriction and a no-socket isolation story would let a team
    run untrusted PR code or agent-written code without a disposable VM.
17. **GitHub Actions compatibility shim** (read `.github/workflows` job subset) or a Dagger-style step
    cache. High effort, high noise; only if the "CI for non-PR work" direction finds pull.

## Two bets, stated sharply

- **Bet A — the simple runner wins the self-hoster.** One binary, one SQLite file, repos not DSLs. Every
  competitor's self-host story is a constellation of services; every "cheap alternative" is bolted to
  GitHub. Features 1–5, 10, 12–15 deepen the moat that already exists. Most can ship without touching the
  contract, and all respect "status first".
- **Bet B — the agent runner needs waits, steps and caps before it needs more triggers.** The Sentry →
  PR plan is a credible wedge, but long agent runs are only safe on a shared VM once runs can pause for a
  human, checkpoint steps, and be capped. Features 6–9 are the enabling set; without them the workflow
  re-does work on every resume and an operator cannot bound spend.

## What I would do first (suggested sequence)

1. **Schedule trigger + next-fire preview** (Trigger kind, delivery source, dedupe per slot). Small,
   loud, unlocks "replace the cron job" stories.
2. **Notifications webhook on failed/interrupted/missed** with a recorded delivery. Uses existing
   delivery/replay model; makes `auto` something a team can leave running unattended.
3. **Result file + artifacts** (`AUTO_RESULT`, `AUTO_STATE_DIR/artifacts`). Unlocks the UI showing _what
   happened_, and agent workflows returning PR URLs / summaries.
4. **`auto dev` + local dashboard + `auto mcp`.** Adoption work for the CLI-first audience; cheap.
5. **Waiting state + resume, then step journal in `@auto/sdk`.** Unblocks the sentry-fix workflow's
   review/human gates and makes resumed attempts cheap.
6. **Worker labels + global concurrency + caps.** Needed the moment more than one team shares a worker.
7. **GitHub trigger.** The second event source after Sentry, same shape as the Sentry handler.

Deliberately **not** recommended: a visual builder, a hosted DSL, multi-language SDKs, a data-pipeline
position (Airflow/Prefect), or competing with Sentry/CodeRabbit on the fix itself. `auto`'s advantage is
that it is the boring, legible, ownable runner underneath.

## Sources

- Trigger.dev: <https://trigger.dev/pricing>, <https://docs.trigger.dev/introduction>,
  <https://trigger.dev/docs/self-hosting/overview.md>
- Inngest: <https://www.inngest.com/docs/features/inngest-functions/steps-workflows>,
  <https://www.inngest.com/pricing>, <https://www.inngest.com/docs/self-hosting>
- Temporal: <https://temporal.io/pricing>
- Hatchet: <https://hatchet.run/>, <https://docs.hatchet.run/self-hosting>
- Windmill: <https://windmill.dev/docs/intro>, <https://www.windmill.dev/docs/compared_to/pipedream_alternatives>
- GitHub Actions limits: <https://docs.github.com/en/actions/reference/limits>; self-hosted runner billing
  episode: <https://dev.to/r0bbie/alternatives-to-github-actions-for-self-hosted-runners-5eaj>
- Blacksmith: <https://blacksmith.sh/>; RunsOn: <https://runs-on.com/alternatives-to/github-actions-runners/>
- CodeRabbit: <https://docs.coderabbit.ai/>; Devin: <https://devin.ai/pricing>
- Repository: `README.md`, `docs/architecture.md`, `docs/guardrails.md`, `docs/plans/sentry-autofix.md`,
  `src/domain/`, `src/http/`.
