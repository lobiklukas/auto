import { Effect, Layer, Ref } from "effect";
import { RunLogStore } from "../stores.ts";
import { MemoryTables, type Tables } from "./tables.ts";

/** In-memory RunLogStore for tests (Ref operations cannot fail). */
export const memoryRunLogStore: Layer.Layer<RunLogStore, never, MemoryTables> = Layer.effect(
  RunLogStore,
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    return RunLogStore.of({
      append: ({ runId, workerId, chunks }) =>
        Ref.modify(tables, (current): [number | undefined, Tables] => {
          const run = current.runs.get(runId);
          if (run === undefined || run.status !== "running" || run.workerId !== workerId) {
            return [undefined, current];
          }
          const existing = current.logs.get(runId) ?? [];
          const first = existing.length + 1;
          const appended = chunks.map((chunk, index) => ({ runId, seq: first + index, ...chunk }));
          const all = [...existing, ...appended];
          return [all.length, { ...current, logs: new Map(current.logs).set(runId, all) }];
        }),
      list: (runId, { after, limit }) =>
        Ref.get(tables).pipe(
          Effect.map((current) =>
            (current.logs.get(runId) ?? []).filter((chunk) => chunk.seq > after).slice(0, limit),
          ),
        ),
      lastSeq: (runId) =>
        Ref.get(tables).pipe(Effect.map((current) => current.logs.get(runId)?.length ?? 0)),
    });
  }),
);
