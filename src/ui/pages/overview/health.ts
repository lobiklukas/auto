/**
 * The overview's numbers, worked out in the browser from the newest runs:
 * the counts by status, the success rate, and which automations need
 * attention. `RunWindow` names what the numbers cover.
 */
import { successRate } from "@/components/runs";
import { formatShortTime } from "@/lib/format";
import type { Automation } from "../../../domain/Automation.ts";
import { isFinished, type Run } from "../../../domain/Run.ts";

/** The runs the numbers cover: every run, or the newest `size` when the list hit its limit. */
export type RunWindow = { readonly size: number; readonly complete: boolean };

export const windowOf = (runs: ReadonlyArray<Run>, limit: number): RunWindow => ({
  size: runs.length,
  complete: runs.length < limit,
});

/** "last 200 runs", or "all 12 runs" when the window holds every run. */
export const windowCaption = ({ size, complete }: RunWindow): string =>
  complete ? `all ${size} ${size === 1 ? "run" : "runs"}` : `last ${size} runs`;

export type RunStats = {
  readonly running: number;
  readonly queued: number;
  /** Failed and interrupted. */
  readonly failed: number;
  readonly finished: number;
  readonly succeeded: number;
  /** Succeeded over finished, as a whole percent; null while none finished. */
  readonly rate: number | null;
};

export const statsOf = (runs: ReadonlyArray<Run>): RunStats => {
  const count = (keep: (run: Run) => boolean) => runs.filter(keep).length;
  return {
    running: count((run) => run.status === "running"),
    queued: count((run) => run.status === "queued"),
    failed: count((run) => run.status === "failed" || run.status === "interrupted"),
    finished: count((run) => isFinished(run.status)),
    succeeded: count((run) => run.status === "succeeded"),
    rate: successRate(runs),
  };
};

/** An automation listed under "Needs attention", with the run that put it there. */
export type Attention = { readonly automation: Automation; readonly run: Run };

/**
 * The enabled automations whose last run failed or was interrupted. A disabled
 * one, or one that never ran, is a choice and not a problem. `runs` is newest
 * first.
 */
export const needingAttention = (
  automations: ReadonlyArray<Automation>,
  runs: ReadonlyArray<Run>,
): ReadonlyArray<Attention> =>
  automations.flatMap((automation) => {
    if (!automation.enabled) return [];
    const run = runs.find((candidate) => candidate.automationId === automation.id);
    return run?.status === "failed" || run?.status === "interrupted" ? [{ automation, run }] : [];
  });

/** The reason line: "Last run failed · Dec 18, 23:36:22". */
export const attentionReason = ({ run }: Attention): string =>
  `Last run ${run.status} · ${formatShortTime(run.finishedAt ?? run.queuedAt)}`;
