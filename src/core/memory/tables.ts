import { Context, Layer, Ref } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { Run, RunLogChunk } from "../../domain/Run.ts";

/**
 * The rows the memory automation, run and log stores share, in one Ref, so an
 * operation that spans them (delete an automation and cancel its queued runs,
 * claim runs with their automations, append logs for the lease holder) is one
 * `Ref.modify`, as atomic as the D1 batch it mirrors.
 */
export type Tables = {
  readonly automations: ReadonlyMap<string, Automation>;
  readonly runs: ReadonlyMap<string, Run>;
  readonly logs: ReadonlyMap<string, ReadonlyArray<RunLogChunk>>;
};

export class MemoryTables extends Context.Service<MemoryTables, Ref.Ref<Tables>>()(
  "auto/MemoryTables",
) {
  /** Empty tables, fresh each time the layer is built. */
  static readonly layer: Layer.Layer<MemoryTables> = Layer.effect(
    MemoryTables,
    Ref.make<Tables>({ automations: new Map(), runs: new Map(), logs: new Map() }),
  );
}
