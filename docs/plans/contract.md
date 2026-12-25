# auto v1 contract (the source of truth for every implementation lane)

The domain schemas (`src/domain/*`), the HTTP routes (`src/routes.ts` + `src/api.ts`) and the executor protocol. Every
lane implements against this document. A change to it is made here first.

Conventions: Effect Schema for every shape; ids are `prefix_` + 26 Crockford base32 chars (`src/core/ids.ts`: 10 of
millisecond time, then 16 from a CSPRNG, i.e. 80 random bits, so an id cannot be guessed);
timestamps are ISO UTC strings (`Timestamp`); JSON field names are camelCase; SQL columns are snake_case.

## Ids

| Id           | Prefix |
| ------------ | ------ |
| AutomationId   | `aut_` |
| RunId          | `run_` |
| SecretId       | `sec_` |
| DeliveryId     | `dlv_` |
| NotificationId | `ntf_` |
| InvitationId   | `inv_` |

A `UserId` is Better Auth's own opaque id (1..64 characters), not of this shape.

## Secret (`src/domain/Secret.ts`)

A shared, reusable secret. The value never leaves the server except to an executor that has claimed a run bound to it.

```ts
SecretName = /^[A-Z_][A-Z0-9_]{0,127}$/                // also the default env var name
Secret = { id: SecretId, name: SecretName, description: string, createdAt, updatedAt, lastUsedAt: Timestamp | null,
           usedBy: AutomationId[] }                      // usedBy is computed on read
SecretInput  = { name, value: string (1..65536 chars), description?: string }
SecretUpdate = { value?: string, description?: string }  // rotate and/or describe; the name is immutable
Errors: SecretNotFound(id) 404, SecretNameTaken(name) 409, SecretInUse(id, usedBy) 409, SecretStorageError 500
```

The name and value rules live in the schemas (`SecretName`, `SecretValue`), so a body that breaks one is
`400 InvalidRequest`. `SecretValue` is a string on the wire and `Redacted` once decoded (in `SecretInput`,
`SecretUpdate` and a claim's secrets); only the cipher, the token check and the worker's env and masking unwrap it.

Stored as `secrets(id, name UNIQUE, description, ciphertext, iv, created_at, updated_at, last_used_at)`. The
encryption is AES-256-GCM with the key from `AUTO_SECRET_KEY` (base64, 32 bytes), behind a `SecretCipher` service
(core contract; Web Crypto implementation that is usable on Workers and Bun).

## Team and sign-in (`src/domain/Team.ts`)

One server is one team: everyone in it sees the same automations, secrets, runs and deliveries.

```ts
Role = "owner" | "admin" | "member"
Member = { id: UserId, name: string, email: EmailAddress, role: Role, createdAt: Timestamp }
Invitation = { id: InvitationId, email: EmailAddress, role: Role, invitedBy: string, createdAt, expiresAt: Timestamp }
InvitationInput = { email, role }
MemberUpdate = { role }
CreatedInvitation = { invitation: Invitation, url: string, email: "sent" | "failed" | "off" }
Viewer = { kind: "user", member: Member } | { kind: "token" } | { kind: "open" }   // who makes this request
SignInMethod = "google" | "github" | "email"
Errors: MemberNotFound(id) 404, InvitationNotFound(id) 404, AlreadyMember(email) 409, Forbidden 403,
        TeamStorageError 500, SignInError 500
```

- **Roles.** Every member can use everything but the team itself. An admin or owner invites, revokes, changes roles and
  removes members; only an owner does so for the owner role. Nobody changes or removes themselves, so an owner always
  remains. The admin token (and an open server) acts as an owner. A member who can edit automations can run code with
  any secret, so `member` is not a limit on trust: invite only people you would give the secrets to.
- **Sign-up is by invitation only.** A new user is created only for an address that the provider (Google, GitHub) or
  the emailed link has verified and that has a pending invitation; the user gets its role and the invitation is
  deleted. There is no separate accept step. An invitation lasts 7 days; inviting an address again replaces its
  invitation. The email links to the server and holds no secret, so its `url` can be passed on by hand.
- **The first owner** logs in with the admin token and invites themselves.
- **One user per address.** Signing in with another method for the same verified address links it to the same user.
- **Email link**: single use, 10 minutes, stored hashed. It is sent only to a member or an invited address; the answer
  is the same either way.
- **Removing a member** ends their sessions at once.
- An invitation email that fails is reported in the answer and the invitation stays: the invited person can still sign in.

Sign-in is [Better Auth](https://better-auth.com) (`src/platform/signIn/`), mounted at `/api/auth/*`. It is on when
`AUTO_AUTH_SECRET` (at least 32 characters) is set, which also requires `AUTO_ADMIN_TOKEN` and `AUTO_PUBLIC_URL`; a
server configured halfway does not start. Each method is on when its settings are: `AUTO_GOOGLE_CLIENT_ID` +
`AUTO_GOOGLE_CLIENT_SECRET`, `AUTO_GITHUB_CLIENT_ID` + `AUTO_GITHUB_CLIENT_SECRET`, `AUTO_RESEND_API_KEY` +
`AUTO_EMAIL_FROM` (invitations and sign-in links, through Resend). The callback URLs to register are
`$AUTO_PUBLIC_URL/api/auth/callback/google` and `.../github`. A session lasts 7 days, extended daily while used.

Stored as `invitations` and Better Auth's `auth_users` (+ `role`), `auth_sessions`, `auth_accounts` and
`auth_verifications`, with Better Auth's camelCase columns (migration `0007_team.sql`). Provider tokens are encrypted.

## Trigger (`src/domain/Trigger.ts`)

```ts
HttpTrigger   = { kind: "http", tokenSecret?: SecretName }  // when set, the request needs ?token= or the X-Auto-Token header;
                                                             // without it the hook is public: its URL is the only secret
SentryTrigger = {
  kind: "sentry",
  clientSecret: SecretName,          // the Internal Integration's client secret: verifies Sentry-Hook-Signature
  authToken: SecretName,             // a Sentry API token: reads the latest event for the filters
  baseUrl?: string,                  // an http(s) URL (400 InvalidRequest otherwise); default "https://sentry.io"
  filters: SentryFilters,
}
SentryFilters = {
  on: ("created" | "regression")[],  // default ["created"]; regression = issue.unresolved with substatus "regressed"
  projects?: string[],               // glob, e.g. "pat-*"
  environments?: string[],
  tags?: Record<string, string[]>,   // e.g. { branch: ["MOB-00000-new-pat"] }; all keys must match, any value per key
  levels?: ("debug"|"info"|"warning"|"error"|"fatal")[],
  unhandledOnly?: boolean,
  minEvents?: number,
}
ScheduleTrigger = {
  kind: "schedule",
  cron: string,                     // 5- or 6-field cron expression (Effect Cron.parse)
  timezone?: string,                // IANA timezone; default "UTC" (not stored when omitted)
}
Trigger = HttpTrigger | SentryTrigger | ScheduleTrigger      // tagged on `kind`; default { kind: "http" }
```

Cron expressions and timezones are validated with Effect's `Cron.parse(cron, timezone ?? "UTC")` when the
trigger decodes, so an invalid expression or timezone is `400 InvalidRequest` with the parser's message.
`triggerSecretNames` returns `[]` for a `schedule` trigger.

### The `sentry` trigger

A hook is verified before anything is stored: `Sentry-Hook-Signature` must be the hex HMAC-SHA256 of the raw body
with the `clientSecret` secret's value, compared in constant time. A missing or wrong signature is `401 HookRejected`
and the delivery is `rejected`. A verified hook is stored `pending` and answered `202 { delivery, run: null }` at once
(Sentry waits about a second); it is evaluated after the response (`Background`):

1. The `Sentry-Hook-Resource` header and the body say what it is. `issue` with action `created` is on `created`;
   `issue` with action `unresolved` and the issue's `substatus` `regressed` is on `regression` (an issue someone
   unresolved by hand, substatus `ongoing`, is ignored); `event_alert` (an alert rule's notification) carries its event
   inline and is not subject to `on` (the alert rule decides when it fires). Anything else (another resource such as
   `installation`, another issue action, a body that is not such a webhook) is `ignored` with the reason, never an error.
2. `on` must list the issue webhook's kind.
3. `SentryApi` reads the issue (`GET {baseUrl}/api/0/issues/:id/`) and, unless the alert carried it, its latest event
   (`.../events/latest/`), with the `authToken` secret as a bearer token, within 10 s each.
4. The filters apply in this order, the first that says no naming itself in the reason: `projects` (globs on the
   project slug: `*` any run, `?` one character), `environments`, `levels` (the event's level, else the issue's),
   `unhandledOnly` (an exception mechanism with `handled: false`, or the tag `handled: no`), `minEvents` (the issue's
   event count), `tags` (every key present, with one of its values). A filter left out matches everything; a list
   that is set must contain the value, so an empty list matches nothing.
5. A run is queued with `dedupeKey` `"sentry:<issueId>"` and the event below, or the delivery is `ignored` with a
   reason such as `levels: warning is not one of error, fatal`. A Sentry API failure (or a missing secret) makes it
   `failed`; a replay re-evaluates the stored body and headers, without the signature.

```ts
SentryEvent = {                     // the run's AUTO_EVENT
  source: "sentry", issueId: string, shortId: string,
  project: string,                  // the project slug
  url: string | null,               // the issue's permalink
  environment: string | null, release: string | null,
  tags: Record<string, string>,     // the event's tags
  title: string, culprit: string | null,
  level: string,                    // the event's level, else the issue's
}
```

### The `schedule` trigger

A `schedule` trigger fires an automation on a cron schedule (optional IANA timezone, default UTC). The
`Scheduler` service (`src/core/scheduler.ts`, `tick(now?)`; run every 15 s by the self-hosted Bun server and
every minute by the Cloudflare Worker's Cron Trigger, and available as `POST /api/schedule/tick`) works in one
pass:

1. For every automation whose `trigger.kind` is `schedule`, compute its latest due slot at or before `now`
   (`Cron.prev`, inclusive of a slot exactly at `now`).
2. Skip the slot when it is at or before the automation's baseline: its `createdAt` on creation, or the time its
   schedule trigger was last changed (changing the trigger advances `schedule_state` to now, so a new expression
   does not fire a retroactive slot).
3. Atomically claim the slot in `schedule_state` (`claimSlot` advances only when the slot is newer than
   `last_slot`); a slot already claimed by another ticker is skipped.
4. Record the slot as a `schedule` delivery with `body`/`event` `ScheduleEvent` and dedupe key
   `schedule:<scheduledFor>`: an enabled automation queues a run (through `Runs.enqueue`, so the automation's
   `dedupe` policy applies); a disabled automation records the delivery `ignored` with reason
   `automation is disabled` and no run, still advancing the slot.

At most one slot per automation per tick fires: the latest due slot. A server that was down catches up with one
late run for the latest missed slot instead of a storm of runs; earlier missed slots are not replayed. A failure
in one automation is logged and does not stop the others. Delivery is at-most-once per slot: the slot is claimed
atomically before its delivery is recorded, so a crash or storage failure between the claim and recording the
delivery loses that slot (it is never retried).

A hook request to a `schedule` automation is refused (`401 HookRejected`, recorded as a `rejected` delivery with
no body). Replaying a stored schedule delivery (or an ignored one) goes through the trigger handler and queues a
run with the stored `ScheduleEvent` (`dedupeKey` null) without claiming a slot again — useful for a missed slot
or re-running a disabled automation's delivery.

```ts
ScheduleEvent = {                  // the run's AUTO_EVENT
  source: "schedule",
  scheduledFor: Timestamp,         // the claimed slot, ISO UTC
  cron: string,
  timezone: string,                // the trigger's timezone, or "UTC"
}
```

Stored as `schedule_state(automation_id PRIMARY KEY, last_slot)` (migration `0005_schedule.sql`), the latest
claimed slot per automation, ISO UTC. Deleting an automation removes its `schedule_state` row too.

## Automation (`src/domain/Automation.ts`)

```ts
SecretBinding = { secret: SecretName, env?: string }   // env defaults to the secret name; env name /^[A-Za-z_][A-Za-z0-9_]*$/
Automation = {
  id, name, repo, ref: string | null,                   // ref: branch/sha to check out (null = default branch)
  autoDir, env: EnvVar[], secrets: SecretBinding[],
  trigger: Trigger,
  notify: NotificationRule | null,                      // webhook for failed/interrupted runs; null = off
  concurrency: number,                                  // max running runs of this automation (default 1, 1..32)
  maxAttempts: number,                                  // executor restarts a lost run up to this many attempts (default 3, 1..10)
  dedupe: "none" | "active" | "active-or-succeeded",    // default "active"; see Runs
  enabled: boolean,                                     // a disabled automation records deliveries as ignored
  createdAt, updatedAt,
}
AutomationInput = { name, repo, ref?, autoDir?, env?, secrets?, trigger?, notify?, concurrency?, maxAttempts?, dedupe?, enabled? }
AutomationPatch = Partial<AutomationInput>              // PATCH semantics; arrays replace
```

Field rules live in the schemas (`AutomationName`, `RepoLocation`, `AutoDir`, `EnvName`, `Concurrency`, `MaxAttempts`),
so a body that breaks one is `400 InvalidRequest` and the UI form checks the same schemas: text fields are trimmed,
`name` is 1..120 chars, `repo` is non-empty, `autoDir` is relative without `..`, env names (plain and binding) match
the env name pattern, and a blank `ref` is null.

Validation across fields is `InvalidAutomation` (400): binding to an unknown secret name (a secret binding, a
trigger secret, or `notify.secret`); two bindings to the same env name; a secret env name equal to a plain env key;
a plain env key declared twice.

## Delivery (`src/domain/Delivery.ts`)

Every request to `/hooks/:id` is recorded, and so is every manual run (`POST /api/automations/:id/runs`) and every
claimed schedule slot (`schedule` source, from the scheduler).

```ts
DeliveryStatus = "pending" | "accepted" | "ignored" | "rejected" | "failed"
//  pending  - stored, evaluation not finished (async trigger kinds)
//  accepted - a run was queued (runId set), or deduplicated onto an existing run (runId set, reason "duplicate of run_…")
//  ignored  - a filter or a disabled automation said no, or the automation was deleted meanwhile (reason says which)
//  rejected - authentication failed (bad signature / token), or the body is not JSON; body is not stored, only its size
//  failed   - evaluation crashed (reason); can be replayed
Delivery = { id, automationId, source: "http" | "sentry" | "schedule" | "manual", status, reason: string | null,
             receivedAt, evaluatedAt: Timestamp | null,
             headers: Record<string,string>,          // allowlist only: content-type, user-agent, sentry-hook-resource, sentry-hook-timestamp, request-id
             body: unknown, event: unknown | null,    // event = the normalized event handed to the run
             dedupeKey: string | null, runId: RunId | null }
```

## Notification (`src/domain/Notification.ts`)

An automation can name one secret holding a webhook URL (e.g. a Slack incoming webhook); the server POSTs a JSON
notification when a run of that automation ends `failed` or `interrupted`.

```ts
NotifyOn = "failed" | "interrupted"
NotificationRule = { secret: SecretName, on: NotifyOn[] }   // non-empty; on defaults to ["failed", "interrupted"]
NotificationStatus = "sent" | "failed"
Notification = { id: NotificationId, automationId, runId, secret, status, reason: string | null, attemptedAt }

NotificationPayload = {                                   // the POSTed body
  text: string,                                           // "auto: <name> <status> — <run id>: <error | result summary>"
  automation: { id, name },
  run: { id, status, exitCode, error, result, attempt, finishedAt },  // result is the run's structured result
}
```

- Every failed or interrupted run settled by the server notifies, including a run that fails at claim (a
  missing or unreadable bound secret): `RunQueue.finish`, a failed claim and `RunQueue.expireLeases` hand the run
  to `Notifier` through `Background`; `succeeded` and `cancelled` runs never notify.
- The `Notifier` loads the automation and skips a missing one, `notify: null`, or a status its `on` does not list.
  It reveals `notify.secret` (marking it used when a send is attempted) and requires an http(s) URL; a missing
  secret, an invalid URL or a sender failure records a `failed` notification with the reason (e.g. `secret no
  longer exists: NAME`, `webhook URL is not http(s)`, the webhook's status), a sent one `sent`. `notifyRun` never
  fails.
- Delivery is at-least-once: a POST is retried on a transport error or a 5xx, so a webhook may receive the same
  notification twice, while the attempt is recorded `sent` once any try succeeds. Sender failure reasons carry
  only the status or reason tag, never the webhook URL.
- `text` is Slack-compatible (Slack shows `text` and ignores the extra fields); the payload carries no secret
  values and not the run's whole event. `run.result` is the workflow's structured result, already secret-masked.
- Stored as `notifications(id, automation_id, run_id, secret, status, reason, attempted_at)` (migration
  `0004_notifications.sql`, which also adds `automations.notify` as JSON text, `'null'` = off).

## Run (`src/domain/Run.ts`)

```ts
RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted"
Run = {
  id, automationId, deliveryId: DeliveryId | null,
  status, event: unknown, dedupeKey: string | null,
  attempt: number,                 // 0 while queued, 1 on first claim, +1 on each re-claim after a lost lease
  maxAttempts: number,             // copied from the automation at queue time
  cancelRequested: boolean,
  workerId: string | null, leaseExpiresAt: Timestamp | null,
  exitCode: number | null, error: string | null,
  result: unknown | null,         // the JSON the workflow wrote to $AUTO_STATE_DIR/result.json (secrets masked), else null
  queuedAt, startedAt: Timestamp | null, finishedAt: Timestamp | null,
}
RunLogChunk = { runId, seq: number (1..), stream: "stdout" | "stderr" | "system", text: string, at: Timestamp }
```

`stdout`/`stderr` are no longer columns on the run: logs are chunks in `run_logs(run_id, seq, stream, text, at)`.
`system` chunks are the executor's own lines (checkout, image, setup, config errors, attempt restarts). A terminal reason the
server decides (a claimed run that cannot start, an expired lease) goes in the run's `error` only, never in its logs.

## Trace (`src/domain/Span.ts`)

The OpenTelemetry spans a run's workflow recorded, shown on the run page and by `auto runs trace`.

```ts
RunSpan = { runId, seq: number (1..), attempt: number,
            traceId, spanId, parentSpanId: string | null,
            name, kind: "internal" | "server" | "client" | "producer" | "consumer",
            startMs: number,                  // Unix time in milliseconds, with a fraction (microseconds)
            durationMs: number,
            status: "unset" | "ok" | "error", statusMessage: string | null,
            attributes: Record<string, unknown>,
            events: { name, timeMs: number, attributes }[] }
```

A workflow records a trace by appending OTLP/JSON to the file `AUTO_TRACE_FILE` names (`$AUTO_STATE_DIR/traces-<attempt>.jsonl`):
one `TracesData` / `ExportTraceServiceRequest` object (`{ resourceSpans }`) per line, the OpenTelemetry file exporter's
format, so any language can write it. `@auto/sdk` does it for `runWorkflow` and `trace()`. The file needs no network and
no token, so it works in every container.

- The worker follows the file while the attempt runs, decodes the lines, masks secret values (names, attribute keys and
  values, events, status messages) and ships the spans under the run's lease, the last ones before `finish`. Only ended
  spans are written, so a parent arrives after its children; readers show a span whose parent is unknown as a root.
- It only reads a regular, non-symlink file. A line that is not OTLP/JSON is skipped; a line over 4 MiB ends the
  attempt's trace; at most 5 000 spans of an attempt are shipped. Each says so once in a `system` log line.
- A string is cut at 8 192 chars; a span still over 32 KiB of JSON loses its attributes and events and gets
  `auto.truncated: true`. Resource, scope and links are not stored.
- Shipping is at-least-once and a span is stored once per `(run, traceId, spanId)`: the first write wins.
- A tracing problem never fails a run. The trace file itself is not masked; it is pruned with the state dir.

Stored as `run_spans(run_id, seq, attempt, trace_id, span_id, span)` (migration `0006_run_spans.sql`), `span` the rest as JSON.

### Lifecycle

```text
queued ──claim──▶ running ──finish──▶ succeeded | failed | cancelled
   │                 │
   │cancel           │lease expired (worker lost) ──▶ queued again with attempt kept (resume) if attempt < maxAttempts
   ▼                 │                              ├▶ interrupted otherwise
cancelled            │                              └▶ cancelled if cancel was requested or the automation was deleted
                     └─cancel─▶ cancelRequested=true; the worker kills the process and finishes "cancelled"
```

- **Dedupe** at queue time with the run's `dedupeKey` (null = never deduplicated): `active` returns the existing `queued`
  or `running` run with the same automation and key; `active-or-succeeded` also returns a `succeeded` one; `none`
  never deduplicates.
- **Concurrency**: a claim never gives out a run whose automation already has `concurrency` runs `running`. Global
  capacity is the worker's: it asks for at most its free slots.
- **Order**: FIFO by `queuedAt` among claimable runs.
- **Claim is atomic** (a single SQL transaction / conditional update), so two workers never get the same run.
- **Deleting an automation** cancels its queued runs in the same transaction, and a run is only queued while its
  automation exists, so a run of a deleted automation is never claimed. Its running runs go on; if their worker is
  lost they are cancelled, not requeued.
- A claimed run that cannot start (a bound secret no longer exists or cannot be read) is finished `failed` in the
  claim, with the reason in its `error`.
- A lease that expires records its reason in the run's `error` (no log line), so a log reader that sees `done` has
  every line.

## Executor protocol (HTTP, `Authorization: Bearer $AUTO_EXECUTOR_TOKEN`)

```text
POST /api/executor/claim                 { workerId, slots: number }                              → { runs: ClaimedRun[] }
POST /api/executor/runs/:id/heartbeat    { workerId, attempt }                                    → { cancelRequested, leaseExpiresAt }
POST /api/executor/runs/:id/logs         { workerId, attempt, chunks: { stream, text }[] }        → { lastSeq }
POST /api/executor/runs/:id/spans        { workerId, attempt, spans: Span[] }                     → { lastSeq }   (at most 100 spans)
POST /api/executor/runs/:id/finish       { workerId, attempt, status: "succeeded"|"failed"|"cancelled", exitCode, error, result } → Run
                                         // result is optional on the wire: an older worker that omits it decodes to null
```

A lease is the run's claim: `(workerId, attempt)`. Heartbeat, logs, spans and finish act only while the run is `running` under
that exact lease, else they answer `409 LeaseLost`. So a worker that lost a lease and re-claimed the same run (a new
attempt) cannot keep the old attempt's process alive, write into its logs or finish it. The worker also fences itself:
when no heartbeat sent within the last `leaseMs` was answered (the server unreachable), it stops the process without
reporting, since the server may already have given the run to another attempt. The claim counts as the first beat,
from when it was sent.

A log chunk's `text` is at most 16 384 chars (`400 InvalidRequest` otherwise); a worker splits longer output. A worker
drops a log or span batch the server refuses with a `4xx` other than `409`, and retries a finish only on no answer or a `5xx`.

```ts
ClaimedRun = {
  run: Run,
  automation: Automation,
  secrets: { env: string, value: string }[],   // resolved and decrypted at claim time; never stored by the worker
  resume: boolean,                             // true when attempt > 1: the worker reuses the run's state dir
  leaseMs: number,                             // heartbeat at least every leaseMs / 3
}
```

The lease is 60 s by default (`AUTO_LEASE_MS`, 3 s..1 h; a value out of range fails the server's start). The server expires leases lazily on every claim and, in
self-hosted mode, on a timer every half lease. A worker masks every secret value in log chunks (`***`) before sending them.

The worker sets this env for the workflow process (in addition to the plain env and the secret bindings):
`AUTO_EVENT`, `AUTO_RUN_ID`, `AUTO_AUTOMATION_ID`, `AUTO_AUTOMATION_NAME`, `AUTO_WORKDIR`, `AUTO_AUTO_DIR`,
`AUTO_RUNTIME`, `AUTO_ATTEMPT`, `AUTO_STATE_DIR` (persistent per run across attempts), `AUTO_PORT_BASE` (a block of
100 ports unique among the worker's running runs), `AUTO_URL` (the server's base URL), `AUTO_TRACE_FILE` (where the
workflow appends its spans, see Trace).

A workflow reports a structured result by writing any JSON value to `$AUTO_STATE_DIR/result.json` (at most
32 KiB). The worker reads it when the attempt ends (a failed, timed-out or cancelled run may have one too)
and sends it in `finish`. It only reads a regular, non-symlink file, within a short timeout. A missing file
is `result: null` with no log line; an unreadable, invalid, non-regular or oversized file is `result: null`
with a `system` log line saying why. Secret values (object keys included) are masked as `***` before the
result leaves the worker. The server trusts the worker's 32 KiB cap (there is no server-side size check).

The process starts from the worker's own env minus its `AUTO_*` settings (so `PATH`, `HOME` and tool config carry
over), then the plain env, the secret bindings and the `AUTO_*` contract. The `process` runtime is not a sandbox: the
workflow runs as the worker's user, with that user's env and files, so a worker must not hold credentials (in its env
or home) that its workflows may not use. On a worker that holds the Docker socket (the VM deploy) a `process` run can
use it too, so it is root on the host.

The `container` runtime runs each attempt in one container (`auto-<runId>-<attempt>`, labels `auto.run=<runId>` and
`auto.worker=<workerId>`) and `docker exec`s `setup` and `run` into it. Its env starts from `HOME=/tmp` only (not the
worker's env), then the plain env, the secret bindings and the `AUTO_*` contract, and reaches the container through a
`0600` `--env-file` in a worker-private temp dir (deleted once the container starts), never argv; a value with a line
break fails the run. It runs as the worker's `uid:gid` with `no-new-privileges` on Docker's default bridge network (egress
not restricted), with the workspace and
`AUTO_STATE_DIR` bind-mounted read-write and a checkout's mirror read-only, all at their host paths (so `AUTO_WORKDIR`
and `AUTO_STATE_DIR` hold inside and out). `docker: true` adds the host's Docker socket and its group (asked of the
daemon once per worker). When the attempt ends for any reason, the worker removes the run's containers and every compose
project named `auto-<runId>` or `auto-<runId>-<suffix>` (label `com.docker.compose.project`), with their volumes and
networks; a workflow names its compose projects `auto-$AUTO_RUN_ID[-suffix]`. Anything else a `docker: true` workflow
starts (plain `docker run`, `docker build`, volumes) is the workflow's to remove. At start and every hour the worker
also removes the resources of runs whose containers carry its `auto.worker` label but which it no longer holds.
`sandbox` is refused with a clear error.

**Workspaces.** A local `repo` path runs in place. A git URL is fetched into one bare mirror per URL under the worker's
mirrors root (`AUTO_MIRRORS_DIR`, default `<stateRoot>/mirrors`; never garbage-collected), under a lock, and the run gets
a checkout at `<stateRoot>/checkouts/<runId>`: a `git clone --shared` of the mirror (its own refs, config and hooks,
the mirror's objects borrowed), detached at `ref` (the remote's default branch when null), with `origin` set to the
`repo` URL and the remote's branches as `origin/<branch>`. It is kept across attempts: a resumed attempt
(`attempt > 1`) reuses it as it is. The run's `auto.config` is loaded on its first attempt and kept in
`<stateRoot>/configs/<runId>` (never mounted into a container); resumed attempts use that copy. **Git token rule:** when the run's resolved secrets bind the env name `GIT_TOKEN` (else `GH_TOKEN`)
and the repo is an `http(s)` URL, fetches send `Authorization: Basic base64("x-access-token:<token>")` through
`http.extraheader` given in that one git command's env (not argv); neither the token nor the URL is stored in the
mirror's config. A run's state dir, checkout and kept config are kept `AUTO_STATE_RETENTION` (default 7 days, at least
1 day) after the worker lets go of the run, then pruned by a periodic janitor.

## Public routes

```text
GET    /api/health                                     (no auth)
POST   /api/session            { token }               → sets the HttpOnly `auto_session` cookie (no auth)
GET    /api/session                                    → Viewer
DELETE /api/session                                    → { ok }   (ends the token cookie and the user's session; no auth)
GET    /api/sign-in                                    → { methods: SignInMethod[] }   (no auth; empty = sign-in is off)
*      /api/auth/*                                     Better Auth's own routes (no auth); 404 while sign-in is off

GET    /api/members                                    → Member[]   (by name)
PATCH  /api/members/:id        MemberUpdate            → Member
DELETE /api/members/:id                                → { ok }
GET    /api/invitations                                → Invitation[]   (pending only, newest first)
POST   /api/invitations        InvitationInput         → 201 CreatedInvitation
DELETE /api/invitations/:id                            → { ok }

GET    /api/automations                                → Automation[]
POST   /api/automations        AutomationInput         → 201 Automation
GET    /api/automations/:id                            → Automation
PATCH  /api/automations/:id    AutomationPatch         → Automation
DELETE /api/automations/:id                            → { ok }   (its queued runs are cancelled)
POST   /api/automations/:id/runs  { event, dedupeKey? } → 201 { delivery, run }   (a manual run; see below)

GET    /api/secrets                                    → Secret[]
POST   /api/secrets            SecretInput             → 201 Secret
GET    /api/secrets/:id                                → Secret
PATCH  /api/secrets/:id        SecretUpdate            → Secret
DELETE /api/secrets/:id                                → { ok }   (409 SecretInUse while bound)

GET    /api/runs?automationId=&status=&limit=          → Run[]   (newest first, limit 1..500, default 50)
GET    /api/runs/:id                                   → Run
GET    /api/runs/:id/logs?after=<seq>&limit=           → { chunks: RunLogChunk[], lastSeq, done: boolean }  (after ≥ 0, limit 1..2000, default 500)
GET    /api/runs/:id/spans?after=<seq>&limit=          → { spans: RunSpan[], lastSeq, done: boolean }  (after ≥ 0, limit 1..500, default 200)
POST   /api/runs/:id/cancel                            → Run
POST   /api/runs/:id/retry                             → 201 Run   (a new run with the same event, dedupe skipped)

GET    /api/deliveries?automationId=&status=&limit=    → Delivery[]   (newest first, limit 1..500, default 50)
GET    /api/deliveries/:id                             → Delivery
POST   /api/deliveries/:id/replay                      → Delivery (a new delivery evaluated from the stored body; skips signature)

GET    /api/notifications?automationId=&runId=&limit=  → Notification[] (newest first, limit 1..500, default 50)

POST   /api/schedule/tick                              → { fired: AutomationId[], ignored: AutomationId[] }
                                                         (admin; runs one scheduler pass now)

POST   /hooks/:automationId                            (public; verified by the automation's trigger)
       → 202 { delivery: Delivery, run: Run | null }   (http: evaluated synchronously, run set)
       → 202 { delivery, run: null }                    (sentry: evaluated asynchronously; delivery pending)
       → 401 { error } on a failed signature/token, or on a schedule automation's hook (the delivery is
                        recorded as rejected)
       → 400 { error } InvalidHookBody when the body is not JSON (an empty body is {}); checked after the
                        signature/token, and the delivery is recorded as rejected
       → 500 { error } when the run cannot be queued (storage); the delivery is recorded as failed, replayable.
                        A 500 means no run was queued: once one is, the hook answers 202 even if recording
                        the delivery's outcome fails (the stored delivery then stays pending)
       → 404 unknown automation
```

A manual run (`POST /api/automations/:id/runs`) is an operator's: it skips the trigger's verification and
filters, and queues a run with `event` (any JSON) as its event. It is recorded as a delivery with source `manual`,
no headers, `event` as its body, and `dedupeKey` (1..256 chars after trimming; absent = null, never deduplicated):
the automation's `dedupe` policy applies to that key, so `sentry:<issueId>` lines up with the Sentry webhooks' runs.
A disabled automation records it `ignored` ("automation is disabled") with `run: null`. Replaying a manual delivery
queues its event again with its `dedupeKey`.

Auth for every `/api/*` route not marked otherwise: `Authorization: Bearer $AUTO_ADMIN_TOKEN`, the token's session
cookie, or a signed-in user's session cookie. When `AUTO_ADMIN_TOKEN` is unset (local dev), auth is off and the server logs a warning at start.

The executor routes take `Authorization: Bearer $AUTO_EXECUTOR_TOKEN`. They fail closed: with `AUTO_EXECUTOR_TOKEN`
unset they are open only while `AUTO_ADMIN_TOKEN` is unset too (local dev); with an admin token but no executor token
every executor call is `401 Unauthorized` (a claim carries decrypted secrets), and the server warns at start.

Errors are `{ error: string, code: string }` with `code` = the tagged error's tag. A body, path or query parameter that does not
decode (including a field rule or a limit out of range) is `400` with code `InvalidRequest`.

## Core services (portable: `src/core/`)

- `Automations`, `Secrets`, `Runs`, `Deliveries`, `RunQueue` (claim/heartbeat/logs/spans/finish/expire), `Notifier` (POST
  the run notification on every settled `failed`/`interrupted` run, recording every attempt), `Notifications` (list
  the attempts).
- `Scheduler` (`src/core/scheduler.ts`): `tick(now?)` claims due schedule slots and records their
  deliveries/runs, and `runScheduleTicker` repeats it every 15 seconds (the Bun server forks it; the Cloudflare
  Worker wires it to a `* * * * *` Cron Trigger).
- Stores: `AutomationStore`, `SecretStore`, `RunStore` (+ `claim` and `expireLeases` as store operations, because they
  must be atomic), `RunLogStore`, `RunSpanStore`, `DeliveryStore`, `NotificationStore`, `ScheduleStore` (+ `claimSlot` as one atomic
  compare-and-advance statement over `schedule_state`). Memory adapters for tests; one SQL adapter in
  `src/platform/d1/` over D1 (Workers) or a SQLite file through `node:sqlite` (self-hosted Bun).
- `SecretCipher` (encrypt/decrypt) and `Background` (run an effect after the response: `waitUntil` on Workers, a fiber
  in the server's scope on Bun, inline in tests). The platform provides them.
- `SentryApi` (read an issue and its latest event): one implementation over `HttpClient` (`fetch` on both hosts),
  provided with the infrastructure so tests can stand in for Sentry.
- `NotificationSender` (POST a JSON notification to a webhook URL, 10 s, transient retries; at-least-once, safe
  reasons without the URL): one implementation over `HttpClient` (`fetch` on both hosts), provided with the
  infrastructure so tests can stand in for the webhook.

## Workflow config (`@auto/sdk`)

```ts
Common = { setup?: string, run: string, timeout?: string }  // e.g. "30s", "5m", "3h"; default 60s, max 12h (decodes to a Duration)

AutoConfig =                                        // one shape per runtime ("isolate" is removed, never implemented)
  | { runtime: "process", ...Common }               // a host process
  | { runtime: "sandbox", ...Common }               // refused by the executor
  | { runtime: "container", ...Common, ...Container, image: string }
  | { runtime: "container", ...Common, ...Container, dockerfile: string }

Container = {
  resources?: { cpus?: number, memory?: string },   // limits, e.g. { cpus: 2, memory: "12g" }
  docker?: boolean,                                 // mount the Docker socket (compose, testcontainers)
  cache?: string[],                                 // "name:/abs/path" → volume auto-cache-<automationId>-<name>
}
```

The shapes are exclusive: a container config has exactly one of `image` and `dockerfile`, and a `process` or
`sandbox` config none of the container fields; the schema (and the `defineConfig` type) refuses anything else.

A `dockerfile` (a path inside the repository) is built with its own directory as the context, tagged
`auto-image:<hash of that directory and the Dockerfile's name>`, and not rebuilt while the directory is unchanged; an
`image` is pulled when the host lacks it. A `cache` entry is `name:/absolute/path` (the name a letter or digit, then
letters, digits, `_`, `.` or `-`); the schema refuses anything else. A container's image needs `sh` and `tail` (steps
run as `sh -c`, the container idles on `tail -f /dev/null`), plus `stat` with `docker: true` and `chown` with `cache`.

`@auto/sdk` also exports `runContext({ event?, env? })`: the `AUTO_*` variables and the event (decoded with an optional
Schema) as a typed `RunContext`, throwing `RunContextError` when they are missing or malformed.

`@auto/sdk` also exports `step(name, schema?, fn, options?)`: a durable checkpoint helper that runs `fn` once per run,
saves the schema's JSON-encoded result (plain JSON without a schema) in `$AUTO_STATE_DIR/steps/<name>.json` (the name
matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`) and returns the schema's decoded value on the first call and on a
resumed attempt alike without calling `fn` again, throwing `StepError` on a bad name, missing or blank state dir, file
system error, corrupt file, schema or non-JSON failure. It is an SDK convention only: the platform does not read or
require these files, and they are not secret-masked. Both helpers add no npm dependency beyond `effect`; `step` uses
Node's `node:fs` and `node:crypto` builtins.

`@auto/sdk` also exports the Effect integration: `WorkflowContext` (a `Context.Service` yielding the decoded
`RunContext`), `runWorkflow(program, { env?, openTelemetry?, serviceName?, resultSchema? })` and
`stepEffect(name, schema?, effect, options?)`. `runWorkflow` decodes the run context (rejecting with
`RunContextError` when the `AUTO_*` variables are missing or malformed), provides `WorkflowContext` and a
fetch-backed `HttpClient`, wraps the program in an `auto.workflow` span (`auto.workflow <automationName>` when
the name is non-empty) with `auto.run_id`, `auto.automation_id`, `auto.automation_name` and `auto.attempt`
attributes, writes the returned value to `$AUTO_STATE_DIR/result.json` unless it is `undefined` (`resultSchema`
encodes it to JSON and decodes it back; plain JSON otherwise; a non-JSON or schema-invalid result rejects with
`StepError` and writes no file), logs a failure with `Effect.logError` and rejects the returned promise with the
error. `env` replaces the process env for the run context, the `OTEL_*` configuration and the program's
`ConfigProvider` without mutating `process.env`.

`runWorkflow` also appends every ended, sampled span to `AUTO_TRACE_FILE` when it is set (see Trace), with or without a
collector; the write is synchronous, so a crash or `process.exit` loses only spans that had not ended. With a
collector configured both get the same span ids. `openTelemetry: false` turns both off.

`trace(name, options?, fn)` is the same for a plain Node or Bun workflow: it runs `fn(span)` inside a span that is a
child of the enclosing `trace()` or `step()` (followed through `await` with `AsyncLocalStorage`), returns its result and
records a throw as the span's error. `span` has `setAttributes`, `addEvent`, `traceId` and `spanId`; `options` are
`kind`, `attributes` and `env`. `step()` records an `auto.step.<name>` span as `stepEffect` does. Without
`AUTO_TRACE_FILE` they only run `fn`. They write to auto only, not to an `OTEL_*` collector.

When the standard `OTEL_*` variables are set (`OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_TRACES_EXPORTER=otlp`,
`OTEL_METRICS_EXPORTER=otlp`, `OTEL_LOGS_EXPORTER=otlp`, plus `OTEL_SERVICE_NAME` and
`OTEL_EXPORTER_OTLP_HEADERS`), `runWorkflow` exports Effect's traces, metrics and logs over OTLP/HTTP JSON to
the collector, with resource attributes `service.name` (the `serviceName` option, then `OTEL_SERVICE_NAME`, then
`auto-workflow`; unset or blank falls back, and the SDK's explicit `service.name` overrides
`OTEL_RESOURCE_ATTRIBUTES`) and `auto.run_id`, `auto.automation_id`, `auto.automation_name`, `auto.attempt`,
flushing the exporters (each flush bounded to 3 s) before settling on success or failure; each signal exports
only when its own exporter variable includes `otlp`. A malformed `OTEL_*` tuning variable disables OTLP export
with a warning instead of failing the run. OTLP export leaves the workflow process directly and bypasses the
worker's log and result secret masking — workflows must not emit secrets to a collector.
`auto` stores the spans of the trace file, not metrics or OTLP logs.

`stepEffect` has `step()`'s journal, schema, name and state-dir rules (concurrent calls for the same step
share the first run's outcome, success or failure), resolves its state dir from `options.stateDir`,
`options.env.AUTO_STATE_DIR`, the run's `WorkflowContext.stateDir` or `process.env.AUTO_STATE_DIR`, wraps the
step in an `auto.step.<name>` span with `auto.step` and `auto.step.cached` attributes, fails with `StepError` on
the same conditions, and propagates the effect's own failure without writing anything. The Effect helpers add
no npm dependency beyond `effect` either; OTLP export uses Effect's built-in `effect/observability` and
`effect/http/FetchHttpClient`.
