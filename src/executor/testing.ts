/**
 * Test fixtures for the executor: a workflow repo on disk, claimed runs, and
 * an in-memory `ExecutorClient` that records what the worker reports.
 */
import { NodeServices } from "@effect/platform-node";
import { Duration, Effect, FileSystem, Layer, Option, Path, Redacted, Ref, Schema } from "effect";
import { Automation } from "../domain/Automation.ts";
import type { ClaimedRun, LogChunkInput } from "../domain/Executor.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { LeaseLost, Run } from "../domain/Run.ts";
import { ExecutorClient, ExecutorClientError, type Outcome } from "./client.ts";
import { RuntimesLive } from "./runtime.ts";
import { ExecutorSettings, type ExecutorSettingsShape } from "./settings.ts";
import { WorkspacesLive } from "./workspace.ts";

export const TEST_PORT_RANGE_START = 20_000;
export const TEST_API_URL = "http://auto.test";

const AUTOMATION_ID = AutomationId.make("aut_0000000000000000000000000a");

/** A temp workflow repo with `.auto/auto.config.mjs`, removed with the scope. */
export const workflowRepo = Effect.fn("test.workflowRepo")(function* (config: {
  readonly run: string;
  readonly setup?: string;
  readonly timeout?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-repo-" });
  yield* fs.makeDirectory(path.join(dir, ".auto"));
  yield* fs.writeFileString(
    path.join(dir, ".auto", "auto.config.mjs"),
    `export default ${JSON.stringify({ runtime: "process", ...config })};\n`,
  );
  return dir;
});

export const claimedRun = (options: {
  readonly repo: string;
  readonly runId?: string;
  readonly attempt?: number;
  readonly event?: unknown;
  readonly env?: ReadonlyArray<{ readonly key: string; readonly value: string }>;
  readonly secrets?: ReadonlyArray<{ readonly env: string; readonly value: string }>;
  readonly leaseMs?: number;
}): ClaimedRun => {
  const attempt = options.attempt ?? 1;
  const automation = Schema.decodeUnknownSync(Automation)({
    id: AUTOMATION_ID,
    name: "test automation",
    repo: options.repo,
    ref: null,
    autoDir: ".auto",
    env: options.env ?? [],
    secrets: [],
    trigger: { kind: "http" },
    concurrency: 1,
    maxAttempts: 3,
    dedupe: "active",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const run = Schema.decodeUnknownSync(Run)({
    id: RunId.make(options.runId ?? "run_0000000000000000000000000a"),
    automationId: AUTOMATION_ID,
    deliveryId: null,
    status: "running",
    event: options.event ?? { name: "auto" },
    dedupeKey: null,
    attempt,
    maxAttempts: 3,
    cancelRequested: false,
    workerId: "worker-test",
    leaseExpiresAt: "2026-01-01T00:01:00.000Z",
    exitCode: null,
    error: null,
    queuedAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
  });
  return {
    run,
    automation,
    secrets: (options.secrets ?? []).map(({ env, value }) => ({
      env,
      value: Redacted.make(value),
    })),
    resume: attempt > 1,
    leaseMs: options.leaseMs ?? 60_000,
  };
};

export type ClientCall =
  | { readonly _tag: "Claim"; readonly slots: number }
  | { readonly _tag: "Logs"; readonly runId: RunId; readonly chunks: ReadonlyArray<LogChunkInput> }
  | {
      readonly _tag: "Finish";
      readonly runId: RunId;
      readonly outcome: Outcome;
    };

export type HeartbeatReply = "ok" | "cancel" | "lost" | "hang";

/**
 * An `ExecutorClient` over memory. `claims` are handed out one batch per
 * claim; `heartbeat` answers the n-th beat of a run (from 1) as given
 * (`hang` never answers); the first `failedFinishes` finish calls fail as a
 * network error would.
 */
export const fakeExecutorClient = (
  options: {
    readonly claims?: ReadonlyArray<ReadonlyArray<ClaimedRun>>;
    readonly heartbeat?: (beat: number) => HeartbeatReply;
    readonly failedFinishes?: number;
  } = {},
) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<ClientCall>>([]);
    const claims = yield* Ref.make(options.claims ?? []);
    const beats = yield* Ref.make<ReadonlyMap<RunId, number>>(new Map());
    const failedFinishes = yield* Ref.make(options.failedFinishes ?? 0);
    const record = (call: ClientCall) => Ref.update(calls, (all) => [...all, call]);
    const layer = Layer.succeed(
      ExecutorClient,
      ExecutorClient.of({
        claim: (slots) =>
          Effect.andThen(
            record({ _tag: "Claim", slots }),
            Ref.modify(
              claims,
              ([next = [], ...rest]): [
                ReadonlyArray<ClaimedRun>,
                ReadonlyArray<ReadonlyArray<ClaimedRun>>,
              ] => [next, rest],
            ),
          ),
        heartbeat: ({ id: runId, attempt }) =>
          Effect.gen(function* () {
            const beat = yield* Ref.modify(beats, (all): [number, ReadonlyMap<RunId, number>] => {
              const count = (all.get(runId) ?? 0) + 1;
              return [count, new Map(all).set(runId, count)];
            });
            const reply = options.heartbeat?.(beat) ?? "ok";
            if (reply === "hang") return yield* Effect.never;
            if (reply === "lost") {
              return yield* new LeaseLost({ id: runId, workerId: "worker-test", attempt });
            }
            return {
              cancelRequested: reply === "cancel",
              leaseExpiresAt: "2026-01-01T00:01:00.000Z",
            };
          }),
        appendLogs: ({ id: runId }, chunks) =>
          record({ _tag: "Logs", runId, chunks }).pipe(Effect.as({ lastSeq: 0 })),
        finish: ({ id: runId }, outcome) =>
          Effect.gen(function* () {
            const failing = yield* Ref.modify(failedFinishes, (left) => [left > 0, left - 1]);
            if (failing) return yield* new ExecutorClientError({ message: "connection reset" });
            yield* record({ _tag: "Finish", runId, outcome });
            return claimedRun({ repo: ".", runId }).run;
          }),
      }),
    );
    return { layer, calls: Ref.get(calls) };
  });

/** The text of every shipped chunk of a stream, in order. */
export const shippedText = (
  calls: ReadonlyArray<ClientCall>,
  stream: LogChunkInput["stream"],
): string =>
  calls
    .flatMap((call) => (call._tag === "Logs" ? call.chunks : []))
    .filter((chunk) => chunk.stream === stream)
    .map((chunk) => chunk.text)
    .join("");

export const finishes = (calls: ReadonlyArray<ClientCall>) =>
  calls.flatMap((call) => (call._tag === "Finish" ? [call] : []));

/** Settings over temp dirs: state and clones live under `root`. */
export const testSettings = (
  root: string,
  overrides: Partial<ExecutorSettingsShape> = {},
): ExecutorSettingsShape => ({
  apiUrl: TEST_API_URL,
  executorToken: Option.none(),
  workerId: "worker-test",
  slots: 2,
  stateRoot: `${root}/state`,
  workRoot: `${root}/work`,
  repoRoot: root,
  portRangeStart: TEST_PORT_RANGE_START,
  pollInterval: Duration.millis(50),
  logFlushInterval: Duration.millis(50),
  requestTimeout: Duration.seconds(5),
  gitTimeout: Duration.seconds(30),
  configTimeout: Duration.seconds(30),
  baseEnv: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  ...overrides,
});

/** The worker's real workspace and runtime seams over Node, with the given settings and client. */
export const executorLayer = (
  settings: ExecutorSettingsShape,
  client: Layer.Layer<ExecutorClient>,
) =>
  Layer.mergeAll(WorkspacesLive, RuntimesLive, client).pipe(
    Layer.provideMerge(Layer.succeed(ExecutorSettings, ExecutorSettings.of(settings))),
    Layer.provideMerge(NodeServices.layer),
  );
