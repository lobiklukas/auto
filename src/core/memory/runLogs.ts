import { Effect, Layer, Ref } from "effect";
import { RunLogStore } from "../stores.ts";
import { appendChunks, holdsLease, MemoryTables, type Tables } from "./tables.ts";

/** In-memory RunLogStore for tests (Ref operations cannot fail). */
export const memoryRunLogStore: Layer.Layer<RunLogStore, never, MemoryTables> = Layer.effect(
  RunLogStore,
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    return RunLogStore.of({
      append: ({ chunks, ...lease }) =>
        Ref.modify(tables, (current): [number | undefined, Tables] => {
          if (!holdsLease(current.runs.get(lease.id), lease)) return [undefined, current];
          const all = appendChunks(current, lease.id, chunks);
          return [all.length, { ...current, logs: new Map(current.logs).set(lease.id, all) }];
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
