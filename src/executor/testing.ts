/**
 * Test fixtures for the executor: a workflow repo on disk, claimed runs, and
 * an in-memory `ExecutorClient` that records what the worker reports.
 */
import type { AutoConfigInput } from "@auto/sdk";
import { NodeServices } from "@effect/platform-node";
import {
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Automation } from "../domain/Automation.ts";
import type { ClaimedRun, LogChunkInput } from "../domain/Executor.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { LeaseLost, Run } from "../domain/Run.ts";
import type { Span } from "../domain/Span.ts";
import { ExecutorClient, ExecutorClientError, type Outcome } from "./client.ts";
import { DockerCli } from "./docker/cli.ts";
import { MirrorsLive } from "./mirrors.ts";
import { RuntimesLive } from "./runtimes.ts";
import {
  ExecutorSettings,
  type ExecutorSettingsShape,
  WorkerSettings,
  type WorkerSettingsShape,
} from "./settings.ts";
import { WorkspacesLive } from "./workspace.ts";

export const TEST_PORT_RANGE_START = 20_000;
export const TEST_API_URL = "http://auto.test";

const AUTOMATION_ID = AutomationId.make("aut_0000000000000000000000000a");

/** A temp workflow repo with `.auto/auto.config.mjs` (runtime `process` unless given), removed with the scope. */
export const workflowRepo = Effect.fn("test.workflowRepo")(function* (
  config: Partial<AutoConfigInput> & { readonly run: string },
  /** Where the temp repo is made; the OS temp dir by default. */
  directory?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped(
    directory === undefined ? { prefix: "auto-repo-" } : { prefix: "auto-repo-", directory },
  );
  yield* fs.makeDirectory(path.join(dir, ".auto"));
  yield* fs.writeFileString(
    path.join(dir, ".auto", "auto.config.mjs"),
    `export default ${JSON.stringify({ runtime: "process", ...config })};\n`,
  );
  return dir;
});

/** Runs a shell command (with a git identity) in `cwd`; dies on a non-zero exit or after 30 s. Answers its trimmed output. */
export const sh = Effect.fn("test.sh")(
  function* (cwd: string, command: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make("sh", ["-c", command], {
        cwd,
        env: {
          GIT_AUTHOR_NAME: "auto",
          GIT_AUTHOR_EMAIL: "auto@example.com",
          GIT_COMMITTER_NAME: "auto",
          GIT_COMMITTER_EMAIL: "auto@example.com",
        },
      }),
    );
    const [output, exitCode] = yield* Effect.all(
      [handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) return yield* Effect.die(new Error(`${command}: ${output}`));
    return output.trim();
  },
  Effect.scoped,
  (effect, _cwd, command) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.die(new Error(`${command}: still running after 30 seconds`)),
      }),
    ),
);

/** A git repo with `version` = 1 on the branch `v1` and its sha, then `version` = 2 on main. */
export const gitRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-git-" });
  yield* sh(dir, "git init -q -b main && echo 1 > version && git add . && git commit -qm one");
  const firstSha = yield* sh(dir, "git rev-parse HEAD");
  yield* sh(dir, "git branch v1 && echo 2 > version && git commit -qam two");
  return { dir, url: `file://${dir}`, firstSha };
});

export const claimedRun = (options: {
  readonly repo: string;
  readonly autoDir?: string;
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
    autoDir: options.autoDir ?? ".auto",
    env: options.env ?? [],
    secrets: [],
    trigger: { kind: "http" },
    notify: null,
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
    result: null,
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

/** How the fake server answers a logs or finish call: `network` has no status, `rejected` is a 400. */
export type CallReply = "ok" | "network" | "rejected" | "lost";

export type ClientCall =
  | { readonly _tag: "Claim"; readonly slots: number }
  | {
      readonly _tag: "Logs";
      readonly runId: RunId;
      readonly chunks: ReadonlyArray<LogChunkInput>;
      readonly reply: CallReply;
    }
  | {
      readonly _tag: "Spans";
      readonly runId: RunId;
      readonly spans: ReadonlyArray<Span>;
      readonly reply: CallReply;
    }
  | {
      readonly _tag: "Finish";
      readonly runId: RunId;
      readonly outcome: Outcome;
      readonly reply: CallReply;
    };

export type HeartbeatReply = "ok" | "cancel" | "lost" | "hang";

/**
 * An `ExecutorClient` over memory. `claims` are handed out one batch per
 * claim; `heartbeat` answers the n-th beat of a run (from 1) as given
 * (`hang` never answers); `logs`, `spans` and `finish` answer the n-th such call
 * (from 1) as given. Every call is recorded with its reply.
 */
export const fakeExecutorClient = (
  options: {
    readonly claims?: ReadonlyArray<ReadonlyArray<ClaimedRun>>;
    readonly heartbeat?: ((beat: number) => HeartbeatReply) | undefined;
    readonly logs?: ((call: number) => CallReply) | undefined;
    readonly spans?: ((call: number) => CallReply) | undefined;
    readonly finish?: ((call: number) => CallReply) | undefined;
  } = {},
) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<ClientCall>>([]);
    const claims = yield* Ref.make(options.claims ?? []);
    const beats = yield* Ref.make<ReadonlyMap<RunId, number>>(new Map());
    const record = (call: ClientCall) => Ref.update(calls, (all) => [...all, call]);
    const count = (tag: ClientCall["_tag"]) =>
      Ref.get(calls).pipe(Effect.map((all) => all.filter((call) => call._tag === tag).length + 1));
    /** Fails as the server's `reply` would, after the call is recorded. */
    const answer = (runId: RunId, attempt: number, reply: CallReply) => {
      switch (reply) {
        case "ok":
          return Effect.void;
        case "network":
          return Effect.fail(
            new ExecutorClientError({ message: "connection reset", status: null }),
          );
        case "rejected":
          return Effect.fail(new ExecutorClientError({ message: "HTTP 400", status: 400 }));
        case "lost":
          return Effect.fail(new LeaseLost({ id: runId, workerId: "worker-test", attempt }));
      }
    };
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
        appendLogs: ({ id: runId, attempt }, chunks) =>
          Effect.gen(function* () {
            const reply = options.logs?.(yield* count("Logs")) ?? "ok";
            yield* record({ _tag: "Logs", runId, chunks, reply });
            yield* answer(runId, attempt, reply);
            return { lastSeq: 0 };
          }),
        appendSpans: ({ id: runId, attempt }, spans) =>
          Effect.gen(function* () {
            const reply = options.spans?.(yield* count("Spans")) ?? "ok";
            yield* record({ _tag: "Spans", runId, spans, reply });
            yield* answer(runId, attempt, reply);
            return { lastSeq: 0 };
          }),
        finish: ({ id: runId, attempt }, outcome) =>
          Effect.gen(function* () {
            const reply = options.finish?.(yield* count("Finish")) ?? "ok";
            yield* record({ _tag: "Finish", runId, outcome, reply });
            yield* answer(runId, attempt, reply);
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
    .flatMap((call) => (call._tag === "Logs" && call.reply === "ok" ? call.chunks : []))
    .filter((chunk) => chunk.stream === stream)
    .map((chunk) => chunk.text)
    .join("");

/** Every span the server accepted, in order. */
export const shippedSpans = (calls: ReadonlyArray<ClientCall>): ReadonlyArray<Span> =>
  calls.flatMap((call) => (call._tag === "Spans" && call.reply === "ok" ? call.spans : []));

/** The finish calls the server accepted. */
export const finishes = (calls: ReadonlyArray<ClientCall>) =>
  calls.flatMap((call) => (call._tag === "Finish" && call.reply === "ok" ? [call] : []));

/** Every finish call, accepted or not. */
export const finishAttempts = (calls: ReadonlyArray<ClientCall>) =>
  calls.flatMap((call) => (call._tag === "Finish" ? [call] : []));

/** Settings over temp dirs: state dirs, checkouts and mirrors live under `root`. */
export const testSettings = (
  root: string,
  overrides: Partial<ExecutorSettingsShape> = {},
): ExecutorSettingsShape => ({
  apiUrl: TEST_API_URL,
  workerId: "worker-test",
  stateRoot: `${root}/state`,
  mirrorsRoot: `${root}/mirrors`,
  containerUser: "1000:1000",
  repoRoot: root,
  portRangeStart: TEST_PORT_RANGE_START,
  logFlushInterval: Duration.millis(50),
  gitTimeout: Duration.seconds(30),
  imageTimeout: Duration.seconds(30),
  dockerTimeout: Duration.seconds(10),
  configTimeout: Duration.seconds(30),
  baseEnv: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  ...overrides,
});

/** The pull loop's settings, polling quickly. */
export const testWorkerSettings = (overrides: Partial<WorkerSettingsShape> = {}) =>
  Layer.succeed(
    WorkerSettings,
    WorkerSettings.of({
      executorToken: Option.none(),
      slots: 2,
      pollInterval: Duration.millis(50),
      requestTimeout: Duration.seconds(5),
      stateRetention: Duration.days(7),
      janitorInterval: Duration.hours(1),
      ...overrides,
    }),
  );

/** A docker CLI for runs that never use it: every command answers with no output. */
export const idleDockerCli = Layer.succeed(
  DockerCli,
  DockerCli.of({
    installed: Effect.succeed(true),
    run: () => Effect.succeed(""),
    start: () => Effect.die("docker is not available in this test"),
  }),
);

/**
 * The worker's real workspace and runtime seams over Node, with the given
 * settings, client and docker CLI (idle by default).
 */
export const executorLayer = (
  settings: ExecutorSettingsShape,
  client: Layer.Layer<ExecutorClient>,
  docker: Layer.Layer<
    DockerCli,
    never,
    ExecutorSettings | ChildProcessSpawner.ChildProcessSpawner
  > = idleDockerCli,
) =>
  Layer.mergeAll(WorkspacesLive, RuntimesLive, client).pipe(
    Layer.provideMerge(Layer.merge(MirrorsLive, docker)),
    Layer.provideMerge(Layer.succeed(ExecutorSettings, ExecutorSettings.of(settings))),
    Layer.provideMerge(NodeServices.layer),
  );
