# Tooling

Pinned dependency versions live in `package.json`; `bun.lock` locks the tree. Tool versions are pinned
in `mise.toml` (Bun 1.4.5, Node 24.23.0).

| Tool                             | Role                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| mise                             | Toolchain pins, install hook, tasks (`mise run check`, `build`, `dev`, `test:e2e`)     |
| Bun                              | Package manager and runtime; runs `alchemy dev`, the executor process, project scripts |
| Node + Vitest + `@effect/vitest` | Test runner and scoped Effect tests                                                    |
| Alchemy v2                       | `alchemy dev` local simulators (workerd Workers, D1, Vite Website) and deploy          |
| Effect 4.2                       | Schemas, services, HTTP router, Effect UI, DevTools                                    |
| Vite + Tailwind v4               | UI dev server/build, token CSS                                                         |
| Oxfmt / Oxlint + Effect plugin   | Formatting, linting (`no-explicit-any`, no `as` casts, Effect rules)                   |
| Playwright + axe                 | Browser tests and accessibility                                                        |
| Docker + Caddy                   | Self-hosted image (`Dockerfile`) and the single-VM stack (`deploy/vm/compose.yml`)     |

`.mcp.json` registers the Effect UI DevTools MCP server at `http://127.0.0.1:4774/mcp`, which
`DevToolsVite.plugin()` starts under Vite dev (`mise run dev`). It inspects the running app's models and
message log; keep it on loopback.

Editors: `.nvim.lua` / `.lazy.lua` / `.zed/settings.json` are carried over from the cafe-stack
convention; `tsrs` is not installed in this POC yet, so the language server falls back to the default
TypeScript tooling.

## Commands

```sh
mise trust && mise install
mise run check       # typecheck, lint, test, format:check
mise run dev         # alchemy dev
mise run serve       # self-hosted Bun server (SQLite) on :8080
mise run worker      # executor worker against it
mise run build       # vite build
mise run test:e2e
```
