# Users and auth: how Effect projects do it, and what auto should use

Read in December 2026, before replacing the single admin token with users. Nothing here is built yet; the behavior will
go in [`../plans/contract.md`](../plans/contract.md) first.

## Recommendation

Use [Better Auth](https://better-auth.com) (MIT) directly, behind one service of our own. It brings the Google and
GitHub sign-in, sessions, organization, member and invitation tables and rules. We write the email sender, the Effect
wrapper, the route checks and the UI.

## What other projects use

| Project (commit)                                                       | Effect   | Sign-in                                                             | Invitations                                                        |
| ---------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [executor](https://github.com/RhysSullivan/executor) `5149a45`         | 4.2.1    | Better Auth: Google and GitHub in the cloud, password + OIDC on own | Better Auth `organization`                                         |
| [latitude-llm](https://github.com/latitude-dev/latitude-llm) `aefab7c` | 4.0 beta | Better Auth: Google, GitHub, magic link, SSO                        | Better Auth `organization`; the email is sent from a queue         |
| [alchemy](https://github.com/alchemy-run/alchemy-effect) `06c177dc`    | 4.x      | Publishes `@alchemy.run/better-auth`, an Effect wrapper             | Not covered                                                        |
| [hazel](https://github.com/HazelChat/hazel) `3855af0`                  | 4.2.1    | `@yielded/auth` (Effect-native): Google, GitHub, passkeys           | Own code: hashed token, 7 days, email must match, Cloudflare Email |
| [maple](https://github.com/Makisuo/maple) `5807930`                    | 4.2.1    | Clerk (hosted service), or one root password when self-hosted       | Not checked                                                        |
| [Cap](https://github.com/CapSoftware/Cap) `6819784`                    | 3.22     | NextAuth + WorkOS, wrapped in a `CurrentUser` middleware            | Own code                                                           |

None of these wrote OAuth and sessions from scratch. All the Effect ones share a shape: a library or service behind the
edge, and a `CurrentUser` service provided to the handlers.

executor is the closest to auto: the same Effect version, one server on both a self-hosted Bun process and Cloudflare,
one organization per self-hosted instance, a first-run setup that creates the owner, and sign-up closed except by
invitation.

## Options

- **Better Auth, used directly (recommended).** Documented for Effect 4 (`HttpEffect.fromWebHandler`), about 23 M npm
  downloads a week. It is Promise-based, so its calls are wrapped once, with a typed error.
- **`@alchemy.run/better-auth`.** Matches our Alchemy version (`2.0.0-beta.88`), but it needs Alchemy's `RuntimeContext`
  and migrates during `alchemy deploy`, so it does not serve the self-hosted Bun server. Good to copy from: the typed
  `api` proxy and `getSession`.
- **`@yielded/auth`.** The most natural fit in style. First published in September 2026, 50 betas since, about 21 k
  downloads a week. Too young to hold our sessions; look again when it is stable.
- **Clerk or WorkOS.** Least code, but a self-hosted auto would depend on a paid external service.
- **Our own.** OAuth state, PKCE, account linking, session rotation, rate limits and CSRF, all security-critical and
  none of it specific to auto.

## Tested

A throwaway script with `better-auth` 1.7.32 signed two people in by magic link, created an organization, invited the
second by email, accepted, and asked for the GitHub redirect (the redirect only on `node:sqlite`; no real provider or
mailbox was used).

| Host                              | Result                                   |
| --------------------------------- | ---------------------------------------- |
| Bun 1.4.5 and Node, `node:sqlite` | Works; takes our `DatabaseSync` as it is |
| workerd with local D1             | Works with `nodejs_compat`               |

Consequences for auto:

- The API Worker needs the `nodejs_compat` flag, which it does not set today.
- The auth code bundles to 869 KB (232 KB gzipped) for the Worker.
- Better Auth prints its schema as SQL, so its seven tables can be a normal `migrations/0007_*.sql` for both hosts.
- On `node:sqlite` it holds transactions across `await`s. Our stores run `BEGIN IMMEDIATE` on their one connection, so
  the two would interleave: Better Auth gets a connection of its own to the same file.
- On D1 it runs without transactions, so a multi-step write can stop halfway there.

## What stays

- `AUTO_EXECUTOR_TOKEN` and the hooks are machine callers and do not change.
- `AUTO_ADMIN_TOKEN` stays as the CLI's and CI's bearer token and as the way back in. Personal tokens
  (`@better-auth/api-key`) can replace it later.
- `requireAdmin` in `src/http/auth.ts` is the one place every admin route goes through, so it is where a session becomes
  a `CurrentUser` with a role.

## Rules to take

- Sign-up is closed: the first owner, then invited addresses only (executor).
- An invitation is accepted only by its own, verified address (executor's cloud; hazel checks the match).
- Accounts are not linked just because the emails match (latitude).
- An invitation whose email failed to send is reported, not left pending (hazel).
