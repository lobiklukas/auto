/** How one executor worker is configured; read from the environment by `main.ts`. */
import { Context } from "effect";

export type ExecutorSettingsShape = {
  /** The server's base URL; also handed to workflows as `AUTO_URL`. */
  readonly apiUrl: string;
  readonly executorToken: string | undefined;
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
  readonly pollIntervalMs: number;
  readonly logFlushMs: number;
  /** The env every workflow process starts from (the worker's own, without its `AUTO_*` settings). */
  readonly baseEnv: Readonly<Record<string, string>>;
};

export class ExecutorSettings extends Context.Service<ExecutorSettings, ExecutorSettingsShape>()(
  "auto/executor/ExecutorSettings",
) {}

export const PORTS_PER_SLOT = 100;
