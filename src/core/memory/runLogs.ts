import { Effect, Layer, Ref } from "effect";
import type { RunLogChunk } from "../../domain/Run.ts";
import { RunLogStore } from "../stores.ts";

/** In-memory RunLogStore for tests (Ref operations cannot fail). */
export const memoryRunLogStore: Layer.Layer<RunLogStore> = Layer.effect(
  RunLogStore,
  Effect.gen(function* () {
    const rows = yield* Ref.make(new Map<string, ReadonlyArray<RunLogChunk>>());
    return RunLogStore.of({
      append: (runId, chunks) =>
        Ref.modify(rows, (map) => {
          const existing = map.get(runId) ?? [];
          const first = existing.length + 1;
          const appended = chunks.map((chunk, index) => ({ runId, seq: first + index, ...chunk }));
          const all = [...existing, ...appended];
          return [all.length, new Map(map).set(runId, all)];
        }),
      list: (runId, { after, limit }) =>
        Ref.get(rows).pipe(
          Effect.map((map) =>
            (map.get(runId) ?? []).filter((chunk) => chunk.seq > after).slice(0, limit),
          ),
        ),
      lastSeq: (runId) => Ref.get(rows).pipe(Effect.map((map) => map.get(runId)?.length ?? 0)),
    });
  }),
);
