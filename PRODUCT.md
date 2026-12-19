# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developer-first, operator-ready. The primary user wrote the workflow in a repository's `.auto` folder.
They open the dashboard to see whether the latest run passed, read its logs when it failed, and cancel or
retry it. Platform or ops operators use the same screens to keep many automations for other people. The
inventory must stay readable when it holds dozens of automations, not five.

## Product Purpose

`auto` is an automation orchestrator: trigger endpoint → TypeScript workflow in your repository's `.auto`
folder. "We orchestrate; your code runs." An operator creates an automation: a repo or local folder, the
`.auto` folder in it, env vars and secret bindings, and a run policy (concurrency, max attempts, dedupe).
Then they fire its webhook. Each request becomes a delivery and queues a run. An executor worker claims
the run, executes it and streams the logs back. Success means a user can answer "did it run, did it pass,
why not" in seconds, and act on the answer (cancel, retry, run now).

## Positioning

The workflow is an ordinary program in the user's own repo, not a DSL or a hosted builder. The platform
only reads `.auto/auto.config.ts`. The dashboard is a window onto runs of the user's code: status, attempts,
exit codes, the event payload, and the raw stdout/stderr stream.

## Operating Context

- The user often arrives from a terminal or editor after pushing or firing a webhook with `curl`.
- Runs move through `queued → running → succeeded | failed | cancelled`. When a worker's lease expires,
  a run goes back to `queued` or ends `interrupted`.
- Logs arrive in chunks (stdout, stderr, system) while the run is going. Secret values are masked as `***`.
- Local dev runs as `alchemy dev` (Cloudflare D1 + Workers + Vite) with a local executor. A deploy runs on
  Cloudflare.

## Capabilities and Constraints

- The UI does today: list, create and delete automations; run now; list runs, filtered by automation;
  run detail with live logs, the event payload, attempt and exit code; cancel and retry.
- The API also has deliveries (with replay), secrets, automation PATCH (enable/disable) and a session/admin
  token. The UI does not use them yet.
- Stack: Effect UI (`effect/ui` Html components, Model/Message/update), Tailwind v4, Vite. There is no
  React. The UI talks to the API over HTTP only.
- Ids are typed and prefixed (`aut_…`, `run_…`, `dlv_…`). Timestamps are ISO UTC.

## Brand Commitments

- Name: `auto`, always lowercase.
- The user set the visual direction: in the spirit of Vercel, drawn from developer tools, terminal
  interfaces and modern SaaS. Principles: clarity, simplicity, precision, consistency, functionality.
- Dark theme only.

## Evidence on Hand

- `examples/hello-auto` is the real deterministic workflow.
- No customers, metrics or testimonials exist. Do not invent any.

## Product Principles

1. Status first: every surface answers "is it healthy?" before anything else.
2. Show the real thing: ids, endpoints, payloads and logs appear verbatim and can be copied. Never
   paraphrase them.
3. One action per moment: run now, cancel and retry sit where the decision is made.
4. Dense but calm: many automations and runs stay scannable without decoration.

## Accessibility & Inclusion

WCAG 2.2 AA. Playwright and axe are in the toolchain, and keyboard and screen-reader paths must keep working.
Status is never shown by colour alone.
