/**
 * The server side of the executor protocol: workers claim queued runs (with
 * their automation and decrypted secrets), keep the lease alive, append logs
 * and finish. Expired leases are settled lazily on every claim.
 */
import { Context, Effect, Layer, Result } from "effect";
import { bindingEnv, type SecretBinding } from "../domain/Automation.ts";
import type {
  ClaimedRun,
  FinishRequest,
  HeartbeatResponse,
  LogChunkInput,
  ResolvedSecret,
} from "../domain/Executor.ts";
import type { RunId } from "../domain/Ids.ts";
import { LeaseLost, type Run, RunNotFound, type RunStorageError } from "../domain/Run.ts";
import { Secrets } from "./secrets.ts";
import { type ClaimedRow, type ExpiredLeases, RunLogStore, RunStore } from "./stores.ts";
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
  readonly heartbeat: (id: RunId, workerId: string) => Effect.Effect<HeartbeatResponse, LeaseError>;
  readonly appendLogs: (
    id: RunId,
    workerId: string,
    chunks: ReadonlyArray<LogChunkInput>,
  ) => Effect.Effect<{ readonly lastSeq: number }, LeaseError>;
  readonly finish: (id: RunId, request: FinishRequest) => Effect.Effect<Run, LeaseError>;
  readonly expireLeases: () => Effect.Effect<ExpiredLeases, RunStorageError>;
};

export class RunQueue extends Context.Service<RunQueue, RunQueueShape>()("auto/RunQueue") {}

/** The env and value of every binding, or the secret names that have no value. */
const bindSecrets = (
  bindings: ReadonlyArray<SecretBinding>,
  values: ReadonlyMap<string, string>,
): Result.Result<ReadonlyArray<ResolvedSecret>, ReadonlyArray<string>> => {
  const bound: ResolvedSecret[] = [];
  const missing = new Set<string>();
  for (const binding of bindings) {
    const value = values.get(binding.secret);
    if (value === undefined) missing.add(binding.secret);
    else bound.push({ env: bindingEnv(binding), value });
  }
  return missing.size > 0 ? Result.fail([...missing]) : Result.succeed(bound);
};

const make = Effect.gen(function* () {
  const store = yield* RunStore;
  const logs = yield* RunLogStore;
  const secrets = yield* Secrets;
  const { leaseMs } = yield* RunQueueConfig;

  /** Fails with LeaseLost, or RunNotFound when the run does not exist at all. */
  const leaseFailure = (id: RunId, workerId: string): Effect.Effect<never, LeaseError> =>
    store
      .get(id)
      .pipe(
        Effect.flatMap((run) =>
          Effect.fail(
            run === undefined ? new RunNotFound({ id }) : new LeaseLost({ id, workerId }),
          ),
        ),
      );

  const expireLeases = Effect.fn("RunQueue.expireLeases")(function* () {
    return yield* store.expireLeases(yield* nowIso);
  });

  /** Fails a claimed run that cannot start, so it does not hold a slot until its lease ends. */
  const failClaimed = Effect.fn("RunQueue.failClaimed")(function* (
    workerId: string,
    run: Run,
    error: string,
  ) {
    const at = yield* nowIso;
    yield* logs.append({
      runId: run.id,
      workerId,
      chunks: [{ stream: "system", text: `${error}\n`, at }],
    });
    yield* store.finish({
      id: run.id,
      workerId,
      status: "failed",
      exitCode: null,
      error,
      finishedAt: at,
    });
  });

  /** The claimed run with its secret values, or why it cannot start. */
  const prepare = Effect.fn("RunQueue.prepare")(function* ({ run, automation }: ClaimedRow) {
    const names = automation.secrets.map((binding) => binding.secret);
    const bound = bindSecrets(automation.secrets, yield* secrets.reveal(names));
    if (Result.isFailure(bound)) {
      return Result.fail(`secret no longer exists: ${bound.failure.join(", ")}`);
    }
    yield* secrets.markUsed(names);
    const claimed: ClaimedRun = {
      run,
      automation,
      secrets: bound.success,
      resume: run.attempt > 1,
      leaseMs,
    };
    return Result.succeed(claimed);
  });

  /**
   * Prepares one claimed run; any failure fails only that run. If even that
   * cannot be stored, the run keeps its lease and is settled when it expires.
   */
  const start = Effect.fn("RunQueue.start")(function* (workerId: string, row: ClaimedRow) {
    const prepared: Result.Result<ClaimedRun, string> = yield* prepare(row).pipe(
      Effect.catch((error) =>
        Effect.succeed(Result.fail(`could not prepare the run: ${error.message}`)),
      ),
    );
    if (Result.isSuccess(prepared)) return prepared.success;
    yield* failClaimed(workerId, row.run, prepared.failure).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `could not fail the claimed run ${row.run.id}; it is settled when its lease expires: ${error.message}`,
        ),
      ),
    );
    return undefined;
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
    const started = yield* Effect.forEach(rows, (row) => start(input.workerId, row));
    return started.filter((claimed) => claimed !== undefined);
  });

  const heartbeat = Effect.fn("RunQueue.heartbeat")(function* (id: RunId, workerId: string) {
    const leaseExpiresAt = yield* isoAfter(leaseMs);
    const run = yield* store.heartbeat({ id, workerId, leaseExpiresAt });
    if (run === undefined) return yield* leaseFailure(id, workerId);
    return { cancelRequested: run.cancelRequested, leaseExpiresAt };
  });

  const appendLogs = Effect.fn("RunQueue.appendLogs")(function* (
    id: RunId,
    workerId: string,
    chunks: ReadonlyArray<LogChunkInput>,
  ) {
    const at = yield* nowIso;
    const lastSeq = yield* logs.append({
      runId: id,
      workerId,
      chunks: chunks.map((chunk) => ({ ...chunk, at })),
    });
    if (lastSeq === undefined) return yield* leaseFailure(id, workerId);
    return { lastSeq };
  });

  const finish = Effect.fn("RunQueue.finish")(function* (id: RunId, request: FinishRequest) {
    const finished = yield* store.finish({
      id,
      workerId: request.workerId,
      status: request.status,
      exitCode: request.exitCode,
      error: request.error,
      finishedAt: yield* nowIso,
    });
    if (finished === undefined) return yield* leaseFailure(id, request.workerId);
    return finished;
  });

  return RunQueue.of({ claim, heartbeat, appendLogs, finish, expireLeases });
});

export const RunQueueLive = Layer.effect(RunQueue, make);
