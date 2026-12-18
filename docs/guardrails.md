# Guardrails

- Platform isolation: domain/core/API/UI must not import `src/platform/` or Alchemy/Cloudflare modules.
- Decode untrusted input with Schema (HTTP bodies, `auto.config.ts`, executor responses, D1 rows).
- Expected failures are typed (`Schema.TaggedError`) and mapped to HTTP status codes in
  `src/http/respond.ts`; every error body is `{ error, code }`.
- Every hook request is recorded as a delivery, whatever its outcome; a run that cannot start (deleted
  automation, missing secret, bad config) finishes `failed` with the reason in its logs.
- Secret values never leave the server except in a claim, and the worker masks them in every log chunk.
- Run state changes that race (automation delete, enqueue with dedupe, claim, cancel, lease expiry, log
  append) are single store operations.
- No `as` casts, no `any`, no non-null assertions — enforced by `oxlint.config.ts`.
- Never commit `.env`, `.alchemy/`, `.auto-state/`, `node_modules/`, `dist/`, `repos/`.
- Verify with `mise run check`, `mise run build`, and `mise run test:e2e` for UI changes. Deploy only with
  explicit approval.
