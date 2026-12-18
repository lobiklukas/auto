# Guardrails

- Platform isolation: domain/core/API/UI must not import `src/platform/` or Alchemy/Cloudflare modules.
- Decode untrusted input with Schema (HTTP bodies, `auto.config.ts`, executor responses, D1 rows).
- Expected failures are typed (`Schema.TaggedError`) and mapped to HTTP status codes in `src/api.ts`.
- Runs are recorded even when the executor fails; a failed executor call becomes a failed run.
- No `as` casts, no `any`, no non-null assertions — enforced by `oxlint.config.ts`.
- Never commit `.env`, `.alchemy/`, `node_modules/`, `dist/`, `repos/`.
- Verify with `mise run check`, `mise run build`, and `mise run test:e2e` for UI changes. Deploy only with
  explicit approval.
