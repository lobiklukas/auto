/**
 * The server side of the executor protocol: workers claim queued runs (with
 * their automation and decrypted secrets), keep the lease alive, append logs
 * and spans, and finish. Expired leases are settled lazily on every claim.
 */
import { Context, Effect, Layer, Result, Schema } from "effect";
import { type Automation, bindingEnv } from "../domain/Automation.ts";
import type {
  ClaimedRun,
  FinishRequest,
  HeartbeatResponse,
  Lease,
  LogChunkInput,
  ResolvedSecret,
} from "../domain/Executor.ts";
import type { RunId } from "../domain/Ids.ts";
import { LeaseLost, type Run, RunNotFound, type RunStorageError } from "../domain/Run.ts";
import type { SecretStorageError, SecretValue } from "../domain/Secret.ts";
import type { Span } from "../domain/Span.ts";
import { Background } from "./background.ts";
import { Notifier } from "./notifier.ts";
import { Secrets } from "./secrets.ts";
import {
  type ClaimedRow,
  type ExpiredLeases,
  RunLogStore,
  RunSpanStore,
  RunStore,
} from "./stores.ts";
import { isoAfter, nowIso } from "./time.ts";

export const DEFAULT_LEASE_MS = 60_000;

export class RunQueueConfig extends Context.Service<RunQueueConfig, { readonly leaseMs: number }>()(
  "auto/RunQueueConfig",
) {
  static readonly layer = (leaseMs: number) => Layer.succeed(RunQueueConfig, { leaseMs });
}

type LeaseError = RunNotFound | LeaseLost | RunStorageError;

export type RunQueueShape = {
  readonly claim: (input: {
    readonly workerId: string;
    readonly slots: number;
  }) => Effect.Effect<ReadonlyArray<ClaimedRun>, RunStorageError>;
  readonly heartbeat: (id: RunId, lease: Lease) => Effect.Effect<HeartbeatResponse, LeaseError>;
  readonly appendLogs: (
    id: RunId,
    lease: Lease,
    chunks: ReadonlyArray<LogChunkInput>,
  ) => Effect.Effect<{ readonly lastSeq: number }, LeaseError>;
  readonly appendSpans: (
    id: RunId,
    lease: Lease,
    spans: ReadonlyArray<Span>,
  ) => Effect.Effect<{ readonly lastSeq: number }, LeaseError>;
  readonly finish: (id: RunId, request: FinishRequest) => Effect.Effect<Run, LeaseError>;
  readonly expireLeases: () => Effect.Effect<ExpiredLeases, RunStorageError>;
};

export class RunQueue extends Context.Service<RunQueue, RunQueueShape>()("auto/RunQueue") {}

/** Why a claimed run cannot start; the claim fails the run with it and never returns it. */
class RunCannotStart extends Schema.TaggedError<RunCannotStart>()("RunCannotStart", {
  reason: Schema.String,
}) {}

/** Every secret name the rows' automations bind, once. */
const bindingNames = (
  rows: ReadonlyArray<{ readonly automation: Automation }>,
): ReadonlyArray<string> => [
  ...new Set(rows.flatMap(({ automation }) => automation.secrets.map((binding) => binding.secret))),
];

const make = Effect.gen(function* () {
  const store = yield* RunStore;
  const logs = yield* RunLogStore;
  const spanStore = yield* RunSpanStore;
  const secrets = yield* Secrets;
  const notifier = yield* Notifier;
  const background = yield* Background;
  const { leaseMs } = yield* RunQueueConfig;

  /** Fails with LeaseLost, or RunNotFound when the run does not exist at all. */
  const leaseFailure = (id: RunId, lease: Lease): Effect.Effect<never, LeaseError> =>
    store
      .get(id)
      .pipe(
        Effect.flatMap((run) =>
          Effect.fail(
            run === undefined ? new RunNotFound({ id }) : new LeaseLost({ id, ...lease }),
          ),
        ),
      );

  /**
   * Hands a run settled by the server (finish, a failed claim, lease expiry)
   * to the notifier when it ended `failed` or `interrupted`, and returns it.
   */
  const settled = Effect.fn("RunQueue.settled")(function* (run: Run | undefined) {
    if (run !== undefined && (run.status === "failed" || run.status === "interrupted")) {
      yield* background.run(notifier.notifyRun(run));
    }
    return run;
  });

  const expireLeases = Effect.fn("RunQueue.expireLeases")(function* () {
    const expired = yield* store.expireLeases(yield* nowIso);
    yield* Effect.forEach(expired.interrupted, (run) => settled(run), {
      concurrency: 4,
      discard: true,
    });
    return expired;
  });

  /** Fails a claimed run that cannot start, with the reason as its error. */
  const failClaimed = Effect.fn("RunQueue.failClaimed")(function* (
    workerId: string,
    run: Run,
    { reason }: RunCannotStart,
  ) {
    const failed = yield* store.finish({
      id: run.id,
      workerId,
      attempt: run.attempt,
      status: "failed",
      exitCode: null,
      error: reason,
      result: null,
      finishedAt: yield* nowIso,
    });
    return yield* settled(failed);
  });

  /**
   * The claimed run with its secret values, taken from the values `revealed`
   * once for the whole claim; fails with why the run cannot start.
   */
  const prepare = Effect.fn("RunQueue.prepare")(function* (
    { run, automation }: ClaimedRow,
    revealed: Result.Result<ReadonlyMap<string, SecretValue>, SecretStorageError>,
  ) {
    const bound: ResolvedSecret[] = [];
    const missing = new Set<string>();
    if (automation.secrets.length > 0) {
      if (Result.isFailure(revealed)) {
        return yield* new RunCannotStart({
          reason: `could not prepare the run: ${revealed.failure.message}`,
        });
      }
      for (const binding of automation.secrets) {
        const value = revealed.success.get(binding.secret);
        if (value === undefined) missing.add(binding.secret);
        else bound.push({ env: bindingEnv(binding), value });
      }
    }
    if (missing.size > 0) {
      return yield* new RunCannotStart({
        reason: `secret no longer exists: ${[...missing].join(", ")}`,
      });
    }
    const claimed: ClaimedRun = {
      run,
      automation,
      secrets: bound,
      resume: run.attempt > 1,
      leaseMs,
    };
    return claimed;
  });

  const claim = Effect.fn("RunQueue.claim")(function* (input: {
    readonly workerId: string;
    readonly slots: number;
  }) {
    yield* expireLeases();
    if (input.slots <= 0) return [];
    const rows = yield* store.claim({
      workerId: input.workerId,
      slots: input.slots,
      now: yield* nowIso,
      leaseExpiresAt: yield* isoAfter(leaseMs),
    });
    // One read of every bound secret (none when no run binds one). A secret
    // that cannot be read fails every run of this claim that binds one.
    const revealed = yield* Effect.result(secrets.reveal(bindingNames(rows)));
    // A run that cannot start is failed, so it does not hold a slot until its
    // lease ends. If even that cannot be stored, the run keeps its lease and is
    // settled when it expires.
    const started = yield* Effect.forEach(rows, (row) =>
      prepare(row, revealed).pipe(
        Effect.catchTag("RunCannotStart", (cannotStart) =>
          failClaimed(input.workerId, row.run, cannotStart).pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                `could not fail the claimed run ${row.run.id}; it is settled when its lease expires: ${error.message}`,
              ),
            ),
            Effect.as(undefined),
          ),
        ),
      ),
    );
    const claimed = started.filter((each) => each !== undefined);
    // `lastUsedAt` is informational: a failure to write it does not stop the runs.
    yield* secrets
      .markUsed(bindingNames(claimed))
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(`could not mark the claimed runs' secrets used: ${error.message}`),
        ),
      );
    return claimed;
  });

  const heartbeat = Effect.fn("RunQueue.heartbeat")(function* (id: RunId, lease: Lease) {
    const leaseExpiresAt = yield* isoAfter(leaseMs);
    const run = yield* store.heartbeat({ id, ...lease, leaseExpiresAt });
    if (run === undefined) return yield* leaseFailure(id, lease);
    return { cancelRequested: run.cancelRequested, leaseExpiresAt };
  });

  const appendLogs = Effect.fn("RunQueue.appendLogs")(function* (
    id: RunId,
    lease: Lease,
    chunks: ReadonlyArray<LogChunkInput>,
  ) {
    const at = yield* nowIso;
    const lastSeq = yield* logs.append({
      id,
      ...lease,
      chunks: chunks.map((chunk) => ({ ...chunk, at })),
    });
    if (lastSeq === undefined) return yield* leaseFailure(id, lease);
    return { lastSeq };
  });

  const appendSpans = Effect.fn("RunQueue.appendSpans")(function* (
    id: RunId,
    lease: Lease,
    spans: ReadonlyArray<Span>,
  ) {
    const lastSeq = yield* spanStore.append({ id, ...lease, spans });
    if (lastSeq === undefined) return yield* leaseFailure(id, lease);
    return { lastSeq };
  });

  const finish = Effect.fn("RunQueue.finish")(function* (id: RunId, request: FinishRequest) {
    const finished = yield* store.finish({ id, ...request, finishedAt: yield* nowIso });
    if (finished === undefined) {
      return yield* leaseFailure(id, { workerId: request.workerId, attempt: request.attempt });
    }
    yield* settled(finished);
    return finished;
  });

  return RunQueue.of({ claim, heartbeat, appendLogs, appendSpans, finish, expireLeases });
});

export const RunQueueLive = Layer.effect(RunQueue, make);
