# auto — agent notes

Read `README.md` and `docs/` first. This is the `auto` automation orchestrator (rebuilt from the old
`factory` repo on branch `auto-poc`).

## Boundaries

- `src/domain/` holds Effect Schemas and branded ids. No I/O, no platform imports.
- `src/core/` holds application services and storage/executor **contracts** plus in-memory adapters for
  tests. It must not import Cloudflare/Alchemy or Node/Bun-only APIs.
- `src/api.ts` is the portable HTTP API (`effect/http` HttpRouter layers). It requires `Automations | Runs`
  services; the platform or a test provides them.
- `src/platform/` holds adapters: Cloudflare D1 stores, the HTTP executor client, the Alchemy stack, the
  Worker entry points. Platform imports domain/core, never the reverse.
- `src/executor/` is the local Bun executor process (a `Command.Dev` resource under `alchemy dev`). It runs
  the workflow as a normal program via `runWorkflow`. It does not import the API or platform code.
- `src/ui/` is the Effect UI app; it talks to the API over HTTP only. See `src/ui/AGENTS.md` when present
  and `node_modules/effect/ai-docs/src/90_ui/`.
- `packages/sandbox*` is a kept runtime seam from the old repo; it is not wired into the POC executor yet.

## Effect rules

- Import modules directly (`import * as Effect from "effect/Effect"`).
- Decode untrusted input (HTTP bodies, config files, responses, storage rows) with Schema.
- Model expected failures with `Schema.TaggedError`; map them to HTTP responses in `src/api.ts`.
- Services describe capabilities; layers build implementations. Read configuration at the edges.
- Keep `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` clean. No `as` casts, no `any`, no
  non-null assertions (lint enforces it); decode with Schema or use `satisfies`.
- Run `mise run check` before finishing. Run `mise run test:e2e` for UI changes. Never deploy or destroy
  without approval.

## Runtime contract

- Automation: `{ id, name, repo, autoDir, env: {key,value}[], createdAt }`. `repo` is a local directory
  path (relative to the server cwd) or a git URL.
- Workflow config: `.auto/auto.config.ts` → `{ runtime: "isolate"|"container"|"sandbox", setup?, run, timeout? }`.
- Executor input: `POST /run` `{ runId, automation, event }` → `{ status, exitCode, stdout, stderr, error }`.
- Trigger endpoint: `POST /hooks/:automationId` with any JSON body → `Run`.
