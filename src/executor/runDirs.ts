/**
 * Where a run's directories live under the worker's state root; all are kept
 * across attempts. The subdirectory names are never run ids, so never taken
 * for a state dir.
 */
import type { Path } from "effect";
import type { RunId } from "../domain/Ids.ts";

/** Holds every run's checkout of a git repository. */
export const CHECKOUTS_DIR = "checkouts";

/** Holds every run's loaded `auto.config`; no container mounts it. */
export const CONFIGS_DIR = "configs";

const PARTIAL_SUFFIX = ".partial";

/** The mirrors root unless `AUTO_MIRRORS_DIR` says otherwise. */
export const MIRRORS_DIR = "mirrors";

/** The run's `AUTO_STATE_DIR`. */
export const runStateDir = (path: Path.Path, stateRoot: string, runId: RunId): string =>
  path.join(stateRoot, runId);

/** Where an attempt's workflow appends its spans (`AUTO_TRACE_FILE`), in its state dir. */
export const runTraceFile = (path: Path.Path, stateDir: string, attempt: number): string =>
  path.join(stateDir, `traces-${attempt}.jsonl`);

/** The run's checkout of a git repository. */
export const runCheckoutDir = (path: Path.Path, stateRoot: string, runId: RunId): string =>
  path.join(stateRoot, CHECKOUTS_DIR, runId);

/** Where `dir` is made before it is renamed into place, so `dir` exists only once complete. */
export const partialDirOf = (dir: string): string => `${dir}${PARTIAL_SUFFIX}`;

/** The run a dir under the state root belongs to by its name: `<runId>` or `<runId>.partial`. */
export const runOfDirName = (name: string): string =>
  name.endsWith(PARTIAL_SUFFIX) ? name.slice(0, -PARTIAL_SUFFIX.length) : name;

/** The dir of the run's loaded `auto.config`, written by its first attempt. */
export const runConfigDir = (path: Path.Path, stateRoot: string, runId: RunId): string =>
  path.join(stateRoot, CONFIGS_DIR, runId);

/** Every dir of a run, for retention. */
export const runDirs = (
  path: Path.Path,
  stateRoot: string,
  runId: RunId,
): ReadonlyArray<string> => [
  runStateDir(path, stateRoot, runId),
  runCheckoutDir(path, stateRoot, runId),
  runConfigDir(path, stateRoot, runId),
];
