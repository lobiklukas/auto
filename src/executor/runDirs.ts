/** Where a run's directories live under the worker's state root; both are kept across attempts. */
import type { Path } from "effect";
import type { RunId } from "../domain/Ids.ts";

/** Holds every run's git worktree; never a run id, so never taken for a state dir. */
export const WORKTREES_DIR = "worktrees";

/** The run's `AUTO_STATE_DIR`. */
export const runStateDir = (path: Path.Path, stateRoot: string, runId: RunId): string =>
  path.join(stateRoot, runId);

/** The run's checkout of a git repository. */
export const runWorktreeDir = (path: Path.Path, stateRoot: string, runId: RunId): string =>
  path.join(stateRoot, WORKTREES_DIR, runId);
