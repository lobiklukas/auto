# Guardrails

- Platform isolation: domain/core/API/UI must not import `src/platform/` or Alchemy/Cloudflare modules.
- Decode untrusted input with Schema (HTTP bodies, `auto.config.ts`, executor responses, D1 rows).
- Expected failures are typed (`Schema.TaggedError`) and mapped to HTTP status codes in
  `src/http/respond.ts`; every error body is `{ error, code }`.
- Every hook request is recorded as a delivery, whatever its outcome. A run that cannot start finishes
  `failed`: a reason the server decides (missing or unreadable secret) goes in the run's `error` only; a
  reason the worker finds (checkout, bad config) also goes in its logs as a `system` line.
- Secret values never leave the server except in a claim, and the worker masks them in every log chunk.
  They reach a container through a `0600` env file in a worker-private temp dir deleted after start and a
  git fetch through that one command's env, never argv (visible in `ps`) or a stored git config. Like any
  container env they stay in the container's config (`docker inspect`) while it exists, readable by
  whoever holds the Docker socket.
- The worker masks secret values in a run's spans before shipping them, also as they read inside a JSON string. It
  only reads a regular, non-symlink trace file, in bounded pieces; a tracing problem never fails a run.
- OTLP export to a collector leaves the workflow process directly and is not masked: never log or emit secrets to
  telemetry, and treat `OTEL_EXPORTER_OTLP_HEADERS` as a secret like any other.
- The Docker socket is root on its host. The worker holds it, and so do every `docker: true` run and every
  `process` run on that worker (a child process keeps the worker's groups): on a socket-holding worker
  (the VM deploy) only `container` runs without `docker: true` are isolated. A container run's cleanup is
  by label and compose project name, so it never touches another run's resources.
- That isolation is of files and processes, not of the network. A run container is on Docker's default
  bridge with unrestricted egress: it reaches the internet, the ports of other runs' containers, and the
  cloud metadata server (`169.254.169.254`), which on a VM with a service account hands out that
  account's token. The VM runbook blocks the metadata server for every container; a workflow that must
  not reach something gets that from the host's firewall, not from auto.
- Who controls a run is whoever controls its repository and whoever controls its input: an event payload
  (a Sentry issue's text, a webhook body) that a workflow hands to an agent is untrusted input acting with
  that run's reach.
- Nothing a `container` run can write reaches code the worker runs on its host: the git mirror is mounted
  read-only (a checkout is a clone with its own config and hooks), and a run's `auto.config` runs on the
  host only on its first attempt, from the fresh checkout; resumed attempts reuse the decoded copy kept
  outside every mount. A local `repo` path is mounted read-write as it is, so it is for development.
- The worker only reads a regular, non-symlink `result.json` out of the mounted `AUTO_STATE_DIR` (not a
  FIFO, device, directory or symlink), at most 32 KiB and within a short timeout; anything else is ignored
  with a `system` log line.
- Run state changes that race (automation delete, enqueue with dedupe, claim, cancel, lease expiry, log
  append, finish) are single store operations, and every lease-guarded write
  matches the run's worker and attempt.
- Secret references are checked, not enforced: deleting a secret (`usedBy` check, then delete) can race
  an automation create/patch that binds it. That is tolerated because a claim resolves secrets again
  and fails the run with `secret no longer exists: …`, and a token-protected hook answers 500.
- No `as` casts, no `any`, no non-null assertions — enforced by `oxlint.config.ts`.
- Never commit `.env` (including `deploy/vm/.env`), `.alchemy/`, `.auto-state/`, `data/` (the local SQLite
  database), `node_modules/`, `dist/`, `repos/`.
- One store SQL for every host: `src/platform/d1/` runs on D1 and on SQLite; a schema change is a new file
  in `migrations/`, never an edit of an applied one.
- Verify with `mise run check`, `mise run build`, and `mise run test:e2e` for UI changes. Deploy only with
  explicit approval.
