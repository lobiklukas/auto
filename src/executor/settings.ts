/**
 * How one executor worker is configured, read from the `AUTO_*` environment
 * at startup: `ExecutorSettings` for executing a run (which `auto run` shares),
 * `WorkerSettings` for pulling runs from the server and tending the state root.
 */
import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Path,
  type Redacted,
  Schema,
} from "effect";
import { MAX_CLAIM_SLOTS } from "../domain/Executor.ts";
import { type SandboxSettings, sandboxSettingsConfig } from "./kube/settings.ts";
import { MIRRORS_DIR } from "./runDirs.ts";

export type ExecutorSettingsShape = {
  /** The server's base URL; also handed to workflows as `AUTO_URL`. */
  readonly apiUrl: string;
  readonly workerId: string;
  /** `AUTO_STATE_DIR` is `<stateRoot>/<runId>` and a git repo's checkout `<stateRoot>/checkouts/<runId>`. */
  readonly stateRoot: string;
  /** One bare mirror per git repository URL, shared by every run of it; `<stateRoot>/mirrors` by default. */
  readonly mirrorsRoot: string;
  /** `--user` for containers: the worker's own `uid:gid`, so files in the mounts stay the worker's. */
  readonly containerUser: string | null;
  /** Local repo paths are resolved against this directory. */
  readonly repoRoot: string;
  /** Slot `n` gets `AUTO_PORT_BASE = portRangeStart + n * 100`. */
  readonly portRangeStart: number;
  readonly logFlushInterval: Duration.Duration;
  /** The longest a git fetch, clone or checkout may take. */
  readonly gitTimeout: Duration.Duration;
  /** The longest pulling or building a container image may take. */
  readonly imageTimeout: Duration.Duration;
  /** The longest one short docker command (inspect, run -d, rm) may take. */
  readonly dockerTimeout: Duration.Duration;
  /** The longest loading `auto.config` may take (it runs before the workflow's own timeout). */
  readonly configTimeout: Duration.Duration;
  /** The env every workflow process starts from (the worker's own, without its `AUTO_*` settings). */
  readonly baseEnv: Readonly<Record<string, string>>;
  /** Where `runtime: "sandbox"` makes its pods; null when this worker refuses `sandbox`. */
  readonly sandbox: SandboxSettings | null;
};

export class ExecutorSettings extends Context.Service<ExecutorSettings, ExecutorSettingsShape>()(
  "auto/executor/ExecutorSettings",
) {}

export type WorkerSettingsShape = {
  readonly executorToken: Option.Option<Redacted.Redacted<string>>;
  /** Runs this worker executes at once. */
  readonly slots: number;
  readonly pollInterval: Duration.Duration;
  /** The longest one call to the server may take; a heartbeat is also bounded by its interval. */
  readonly requestTimeout: Duration.Duration;
  /** How long a run's dirs are kept after this worker let go of the run. */
  readonly stateRetention: Duration.Duration;
  /** How often orphaned containers are removed and expired run dirs pruned. */
  readonly janitorInterval: Duration.Duration;
};

export class WorkerSettings extends Context.Service<WorkerSettings, WorkerSettingsShape>()(
  "auto/executor/WorkerSettings",
) {}

export const PORTS_PER_SLOT = 100;

/** What the settings take from the worker's own process; `main.ts` reads it. */
export type WorkerProcess = {
  readonly hostname: string;
  readonly pid: number;
  readonly cwd: string;
  /** Undefined where the platform has no POSIX ids. */
  readonly uid: number | undefined;
  readonly gid: number | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
};

/** The worker's own env minus its `AUTO_*` settings, so tokens never reach a workflow. */
export const baseEnvOf = (env: WorkerProcess["env"]): Record<string, string> => {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !key.startsWith("AUTO_")) base[key] = value;
  }
  return base;
};

const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum, maximum })));

/**
 * A worker prunes only runs it does not hold, so a run held by another worker
 * on the same state root must stay younger than the retention: no attempt
 * outlives the 12 h timeout, and each attempt's start renews the run's dirs.
 */
export const MIN_STATE_RETENTION = Duration.days(1);

const StateRetention = Schema.DurationFromString.pipe(
  Schema.check(
    Schema.makeFilter((retention: Duration.Duration) =>
      Duration.isGreaterThanOrEqualTo(retention, MIN_STATE_RETENTION)
        ? undefined
        : `must be at least ${Duration.format(MIN_STATE_RETENTION)}`,
    ),
  ),
);

/** The execution settings from the `AUTO_*` config; a value out of range fails the worker's start. */
export const executorSettingsLayer = (worker: WorkerProcess) =>
  Layer.effect(
    ExecutorSettings,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const settings = yield* Config.all({
        apiUrl: Config.String("AUTO_URL"),
        workerId: Config.String("AUTO_WORKER_ID").pipe(
          Config.withDefault(`${worker.hostname}-${worker.pid}`),
        ),
        stateRoot: Config.String("AUTO_STATE_ROOT").pipe(Config.withDefault(".auto-state")),
        mirrorsRoot: Config.option(Config.String("AUTO_MIRRORS_DIR")),
        // Every slot's block of ports stays within 1..65535, whatever the slot count.
        portRangeStart: Config.schema(
          intBetween(1, 65_536 - MAX_CLAIM_SLOTS * PORTS_PER_SLOT),
          "AUTO_PORT_RANGE_START",
        ).pipe(Config.withDefault(20_000)),
        sandbox: sandboxSettingsConfig,
      });
      const stateRoot = path.resolve(worker.cwd, settings.stateRoot);
      return ExecutorSettings.of({
        ...settings,
        stateRoot,
        mirrorsRoot: Option.match(settings.mirrorsRoot, {
          onNone: () => path.join(stateRoot, MIRRORS_DIR),
          onSome: (dir) => path.resolve(worker.cwd, dir),
        }),
        containerUser:
          worker.uid === undefined || worker.gid === undefined
            ? null
            : `${worker.uid}:${worker.gid}`,
        repoRoot: worker.cwd,
        logFlushInterval: Duration.millis(500),
        gitTimeout: Duration.minutes(10),
        imageTimeout: Duration.minutes(30),
        dockerTimeout: Duration.minutes(1),
        configTimeout: Duration.minutes(1),
        baseEnv: baseEnvOf(worker.env),
      });
    }),
  );

/** The pull loop's settings from the `AUTO_*` config; a value out of range fails the worker's start. */
export const workerSettingsLayer = Layer.effect(
  WorkerSettings,
  Effect.gen(function* () {
    const settings = yield* Config.all({
      executorToken: Config.option(Config.Redacted("AUTO_EXECUTOR_TOKEN")),
      slots: Config.schema(intBetween(1, MAX_CLAIM_SLOTS), "AUTO_WORKER_SLOTS").pipe(
        Config.withDefault(2),
      ),
      pollInterval: Config.Duration("AUTO_POLL_INTERVAL").pipe(
        Config.withDefault(Duration.seconds(1)),
      ),
      stateRetention: Config.schema(StateRetention, "AUTO_STATE_RETENTION").pipe(
        Config.withDefault(Duration.days(7)),
      ),
    });
    return WorkerSettings.of({
      ...settings,
      requestTimeout: Duration.seconds(10),
      janitorInterval: Duration.hours(1),
    });
  }),
);
