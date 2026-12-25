/**
 * `auto validate` and `auto run` on the executor's own modules: the same
 * `auto.config` loader, workspace, runtime, env contract and `executeRun`, with
 * an `ExecutorClient` that hands the logs, the trace and the outcome to the CLI instead
 * of a server.
 */
import { Clock, Duration, Effect, Layer, Option, Path, Ref } from "effect";
import { mintAutomationId, mintRunId } from "../core/ids.ts";
import { nowIso } from "../core/time.ts";
import type { Automation, EnvVar } from "../domain/Automation.ts";
import type { ClaimedRun, LogChunkInput, ResolvedSecret } from "../domain/Executor.ts";
import type { Run } from "../domain/Run.ts";
import type { Span } from "../domain/Span.ts";
import { ExecutorClient, type Outcome } from "../executor/client.ts";
import { DockerCliLive } from "../executor/docker/cli.ts";
import { executeRun } from "../executor/execute.ts";
import { MirrorsLive } from "../executor/mirrors.ts";
import { MIRRORS_DIR, runStateDir } from "../executor/runDirs.ts";
import { RuntimesLive } from "../executor/runtimes.ts";
import { baseEnvOf, ExecutorSettings } from "../executor/settings.ts";
import { WorkspacesLive } from "../executor/workspace.ts";

const LOCAL_WORKER_ID = "local";
const LOCAL_AUTOMATION_NAME = "local";
/** Nothing expires a local run; the lease only paces the no-op heartbeat. */
const LOCAL_LEASE_MS = 60_000;
const LOCAL_PORT_RANGE_START = 20_000;

type LocalSettingsInput = {
  /** `AUTO_URL` for the workflow; "" when no server is configured. */
  readonly apiUrl: string;
  /** Parent of the run's `AUTO_STATE_DIR`. */
  readonly stateRoot: string;
};

/** The executor's settings for one run in this process, with the CLI's own env as the base. */
export const localSettings = (input: LocalSettingsInput) =>
  Layer.effect(
    ExecutorSettings,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const stateRoot = path.resolve(input.stateRoot);
      const uid = process.getuid?.();
      const gid = process.getgid?.();
      return ExecutorSettings.of({
        apiUrl: input.apiUrl,
        workerId: LOCAL_WORKER_ID,
        stateRoot,
        mirrorsRoot: path.join(stateRoot, MIRRORS_DIR),
        containerUser: uid === undefined || gid === undefined ? null : `${uid}:${gid}`,
        repoRoot: path.resolve("."),
        portRangeStart: LOCAL_PORT_RANGE_START,
        logFlushInterval: Duration.millis(100),
        gitTimeout: Duration.minutes(10),
        imageTimeout: Duration.minutes(30),
        dockerTimeout: Duration.minutes(1),
        configTimeout: Duration.minutes(1),
        baseEnv: baseEnvOf(process.env),
      });
    }),
  );

type LocalRunInput<R> = {
  readonly repo: string;
  readonly autoDir: string;
  readonly event: unknown;
  readonly env: ReadonlyArray<EnvVar>;
  readonly secrets: ReadonlyArray<ResolvedSecret>;
  /** Each batch of (masked) output, in order. */
  readonly onLogs: (chunks: ReadonlyArray<LogChunkInput>) => Effect.Effect<void, never, R>;
};

export type LocalRunResult = Outcome & { readonly runId: string; readonly stateDir: string };

/** How a local run ended, and the trace it recorded (secrets masked). */
export type LocalRun = { readonly result: LocalRunResult; readonly spans: ReadonlyArray<Span> };

const localClaim = Effect.fn("cli.localClaim")(function* <R>(input: LocalRunInput<R>) {
  const now = yield* nowIso;
  const automation: Automation = {
    id: yield* mintAutomationId,
    name: LOCAL_AUTOMATION_NAME,
    repo: input.repo,
    ref: null,
    autoDir: input.autoDir,
    env: input.env,
    secrets: [],
    trigger: { kind: "http" },
    notify: null,
    concurrency: 1,
    maxAttempts: 1,
    dedupe: "none",
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  const run: Run = {
    id: yield* mintRunId,
    automationId: automation.id,
    deliveryId: null,
    status: "running",
    event: input.event,
    dedupeKey: null,
    attempt: 1,
    maxAttempts: 1,
    cancelRequested: false,
    workerId: LOCAL_WORKER_ID,
    leaseExpiresAt: null,
    exitCode: null,
    error: null,
    result: null,
    queuedAt: now,
    startedAt: now,
    finishedAt: null,
  };
  return {
    run,
    automation,
    secrets: input.secrets,
    resume: false,
    leaseMs: LOCAL_LEASE_MS,
  } satisfies ClaimedRun;
});

/** Runs the workflow at `repo`/`autoDir` once, as a worker would, and returns how it ended. */
export const runLocally = Effect.fn("cli.runLocally")(function* <R>(input: LocalRunInput<R>) {
  const settings = yield* ExecutorSettings;
  const path = yield* Path.Path;
  const logContext = yield* Effect.context<R>();
  const claimed = yield* localClaim(input);
  const claimedAt = yield* Clock.currentTimeMillis;
  const outcome = yield* Ref.make(Option.none<Outcome>());
  const spans = yield* Ref.make<ReadonlyArray<Span>>([]);
  const client = ExecutorClient.of({
    claim: () => Effect.succeed([]),
    heartbeat: () =>
      nowIso.pipe(Effect.map((leaseExpiresAt) => ({ cancelRequested: false, leaseExpiresAt }))),
    appendLogs: (_run, chunks) =>
      input.onLogs(chunks).pipe(Effect.provide(logContext), Effect.as({ lastSeq: 0 })),
    appendSpans: (_run, recorded) =>
      Ref.update(spans, (all) => [...all, ...recorded]).pipe(Effect.as({ lastSeq: 0 })),
    finish: (_run, finished) =>
      Effect.gen(function* () {
        yield* Ref.set(outcome, Option.some(finished));
        return { ...claimed.run, ...finished, finishedAt: yield* nowIso };
      }),
  });
  yield* executeRun(claimed, 0, claimedAt).pipe(
    Effect.provide(
      Layer.mergeAll(WorkspacesLive, RuntimesLive, Layer.succeed(ExecutorClient, client)).pipe(
        Layer.provide(Layer.merge(MirrorsLive, DockerCliLive)),
      ),
    ),
  );
  const finished = yield* Ref.get(outcome);
  if (Option.isNone(finished)) {
    return yield* Effect.die(new Error(`the local run ${claimed.run.id} ended without finishing`));
  }
  const result: LocalRunResult = {
    ...finished.value,
    runId: claimed.run.id,
    stateDir: runStateDir(path, settings.stateRoot, claimed.run.id),
  };
  const run: LocalRun = { result, spans: yield* Ref.get(spans) };
  return run;
});
