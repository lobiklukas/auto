import { Context, Layer, Ref } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { Notification } from "../../domain/Notification.ts";
import type { Run, RunLogChunk } from "../../domain/Run.ts";
import type { RunSpan } from "../../domain/Span.ts";
import type { LeaseInput, LogChunkRecord } from "../stores.ts";

/**
 * The rows the memory automation, run, log and span stores share, in one Ref, so an
 * operation that spans them (delete an automation and cancel its queued runs,
 * claim runs with their automations, append logs for the lease holder) is one
 * `Ref.modify`, as atomic as the D1 batch it mirrors.
 */
export type Tables = {
  readonly automations: ReadonlyMap<string, Automation>;
  readonly runs: ReadonlyMap<string, Run>;
  readonly logs: ReadonlyMap<string, ReadonlyArray<RunLogChunk>>;
  readonly spans: ReadonlyMap<string, ReadonlyArray<RunSpan>>;
  readonly notifications: ReadonlyMap<string, Notification>;
  /** The latest claimed schedule slot per automation id (ISO UTC). */
  readonly schedule: ReadonlyMap<string, string>;
};

export class MemoryTables extends Context.Service<MemoryTables, Ref.Ref<Tables>>()(
  "auto/MemoryTables",
) {
  /** Empty tables, fresh each time the layer is built. */
  static readonly layer: Layer.Layer<MemoryTables> = Layer.effect(
    MemoryTables,
    Ref.make<Tables>({
      automations: new Map(),
      runs: new Map(),
      logs: new Map(),
      spans: new Map(),
      notifications: new Map(),
      schedule: new Map(),
    }),
  );
}

/** The run is running under this lease (worker and attempt). */
export const holdsLease = (run: Run | undefined, lease: LeaseInput): run is Run =>
  run !== undefined &&
  run.status === "running" &&
  run.workerId === lease.workerId &&
  run.attempt === lease.attempt;

/** The run's log with `chunks` appended at the next `seq` numbers. */
export const appendChunks = (
  tables: Tables,
  runId: Run["id"],
  chunks: ReadonlyArray<LogChunkRecord>,
): ReadonlyArray<RunLogChunk> => {
  const existing = tables.logs.get(runId) ?? [];
  return [
    ...existing,
    ...chunks.map((chunk, index) => ({ runId, seq: existing.length + 1 + index, ...chunk })),
  ];
};
