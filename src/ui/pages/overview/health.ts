/**
 * The overview's numbers, worked out in the browser from the newest runs:
 * the counts by status, the success rate, and which automations need
 * attention. `window` names what the numbers cover.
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

/** Why an automation is listed under "Needs attention", most urgent first. */
export type Attention =
  | { readonly _tag: "LastRunFailed"; readonly automation: Automation; readonly run: Run }
  | { readonly _tag: "Disabled"; readonly automation: Automation }
  | { readonly _tag: "NoRuns"; readonly automation: Automation };

const RANK: Record<Attention["_tag"], number> = { LastRunFailed: 0, Disabled: 1, NoRuns: 2 };

/**
 * The automations whose last run failed or was interrupted, then the disabled
 * ones, then the ones with no run in the window. `runs` is newest first.
 */
export const needingAttention = (
  automations: ReadonlyArray<Automation>,
  runs: ReadonlyArray<Run>,
): ReadonlyArray<Attention> =>
  automations
    .flatMap((automation): ReadonlyArray<Attention> => {
      const last = runs.find((run) => run.automationId === automation.id);
      if (last !== undefined && (last.status === "failed" || last.status === "interrupted")) {
        return [{ _tag: "LastRunFailed", automation, run: last }];
      }
      if (!automation.enabled) return [{ _tag: "Disabled", automation }];
      if (last === undefined) return [{ _tag: "NoRuns", automation }];
      return [];
    })
    .toSorted((a, b) => RANK[a._tag] - RANK[b._tag]);

/** The reason line: "Last run failed · Dec 18 23:36:22". */
export const attentionReason = (item: Attention, window: RunWindow): string => {
  switch (item._tag) {
    case "LastRunFailed":
      return `Last run ${item.run.status} · ${formatShortTime(item.run.finishedAt ?? item.run.queuedAt)}`;
    case "Disabled":
      return "Disabled";
    case "NoRuns":
      return window.complete ? "No runs yet" : `No runs in the ${windowCaption(window)}`;
  }
};
