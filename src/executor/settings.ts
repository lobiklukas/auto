/** How one executor worker is configured, read from the `AUTO_*` environment at startup. */
import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  type Option,
  Path,
  type Redacted,
  Schema,
} from "effect";
import { MAX_CLAIM_SLOTS } from "../domain/Executor.ts";

export type ExecutorSettingsShape = {
  /** The server's base URL; also handed to workflows as `AUTO_URL`. */
  readonly apiUrl: string;
  readonly executorToken: Option.Option<Redacted.Redacted<string>>;
  readonly workerId: string;
  /** Runs this worker executes at once. */
  readonly slots: number;
  /** `AUTO_STATE_DIR` is `<stateRoot>/<runId>`, kept across attempts. */
  readonly stateRoot: string;
  /** Where git repositories are cloned, one directory per attempt. */
  readonly workRoot: string;
  /** Local repo paths are resolved against this directory. */
  readonly repoRoot: string;
  /** Slot `n` gets `AUTO_PORT_BASE = portRangeStart + n * 100`. */
  readonly portRangeStart: number;
  readonly pollInterval: Duration.Duration;
  readonly logFlushInterval: Duration.Duration;
  /** The longest one call to the server may take; a heartbeat is also bounded by its interval. */
  readonly requestTimeout: Duration.Duration;
  /** The longest a git clone or checkout may take. */
  readonly gitTimeout: Duration.Duration;
  /** The longest loading `auto.config` may take (it runs before the workflow's own timeout). */
  readonly configTimeout: Duration.Duration;
  /** The env every workflow process starts from (the worker's own, without its `AUTO_*` settings). */
  readonly baseEnv: Readonly<Record<string, string>>;
};

export class ExecutorSettings extends Context.Service<ExecutorSettings, ExecutorSettingsShape>()(
  "auto/executor/ExecutorSettings",
) {}

export const PORTS_PER_SLOT = 100;

/** What the settings take from the worker's own process; `main.ts` reads it. */
export type WorkerProcess = {
  readonly hostname: string;
  readonly pid: number;
  readonly tmpdir: string;
  readonly cwd: string;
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

/** The settings from the `AUTO_*` config; a value out of range fails the worker's start. */
export const executorSettingsLayer = (worker: WorkerProcess) =>
  Layer.effect(
    ExecutorSettings,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const settings = yield* Config.all({
        apiUrl: Config.String("AUTO_URL"),
        executorToken: Config.option(Config.Redacted("AUTO_EXECUTOR_TOKEN")),
        workerId: Config.String("AUTO_WORKER_ID").pipe(
          Config.withDefault(`${worker.hostname}-${worker.pid}`),
        ),
        slots: Config.schema(intBetween(1, MAX_CLAIM_SLOTS), "AUTO_WORKER_SLOTS").pipe(
          Config.withDefault(2),
        ),
        stateRoot: Config.String("AUTO_STATE_ROOT").pipe(Config.withDefault(".auto-state")),
        workRoot: Config.String("AUTO_WORK_ROOT").pipe(
          Config.withDefault(path.join(worker.tmpdir, "auto-work")),
        ),
        // Every slot's block of ports stays within 1..65535, whatever the slot count.
        portRangeStart: Config.schema(
          intBetween(1, 65_536 - MAX_CLAIM_SLOTS * PORTS_PER_SLOT),
          "AUTO_PORT_RANGE_START",
        ).pipe(Config.withDefault(20_000)),
        pollInterval: Config.Duration("AUTO_POLL_INTERVAL").pipe(
          Config.withDefault(Duration.seconds(1)),
        ),
      });
      return ExecutorSettings.of({
        ...settings,
        stateRoot: path.resolve(worker.cwd, settings.stateRoot),
        workRoot: path.resolve(worker.cwd, settings.workRoot),
        repoRoot: worker.cwd,
        logFlushInterval: Duration.millis(500),
        requestTimeout: Duration.seconds(10),
        gitTimeout: Duration.minutes(10),
        configTimeout: Duration.minutes(1),
        baseEnv: baseEnvOf(worker.env),
      });
    }),
  );
