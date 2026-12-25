# Users and auth: how Effect projects do it, and what auto should use

Read in December 2026, before adding users next to the admin token. The behavior itself is in
[`../plans/contract.md`](../plans/contract.md) (Team and sign-in).

## Decision

[Better Auth](https://better-auth.com) (MIT) directly, behind one service of our own (`src/platform/signIn/`). It brings
Google and GitHub sign-in, emailed links, sessions, account linking and rate limits.

Its organization plugin is **not** used, though executor and latitude do. With one team per server a role on the user and
one invitations table are enough, and signing in with the invited address is the acceptance. The plugin would add an
organization to create first, an accept step, and users who are signed in but not members, which executor's self-hosted
server needs about 300 lines of hooks to close. Separate teams on one server would be the reason to adopt it.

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

What building it showed:

- The API Worker needs the `nodejs_compat` flag.
- The auth code bundles to 869 KB (232 KB gzipped) for the Worker.
- Better Auth prints its schema as SQL, so its tables are a normal migration for both hosts; a test compares the two.
- On `node:sqlite` it holds transactions across `await`s by default. On the stores' connection they would take in the
  stores' statements; on a second one, a store's write would block the event loop the transaction needs to finish. So
  it runs without transactions, as it always does on D1. A sign-up cut off between the user and its provider account
  repairs itself: the next sign-in links the account by its verified address.

## What stays

- `AUTO_EXECUTOR_TOKEN` and the hooks are machine callers and do not change.
- `AUTO_ADMIN_TOKEN` stays as the CLI's and CI's bearer token and as the way back in. Personal tokens
  (`@better-auth/api-key`) can replace it later.
- `requireAdmin` in `src/http/auth.ts` is the one place every admin route goes through, so it is where a session becomes
  a `CurrentUser` with a role.

## Rules taken

- Sign-up is closed: invited addresses only (executor), and only verified ones (executor's cloud).
- An invitation whose email failed is reported (hazel). It stays valid here, since signing in needs no link from it.
- Not taken: refusing to link accounts by address (latitude). Better Auth links only when both sides have verified the
  address, and auto creates no unverified user, so nobody can wait for a victim on an address they do not own.
