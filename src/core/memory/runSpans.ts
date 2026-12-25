import { Effect, Layer, Ref } from "effect";
import type { RunSpan } from "../../domain/Span.ts";
import { RunSpanStore } from "../stores.ts";
import { holdsLease, MemoryTables, type Tables } from "./tables.ts";

/** In-memory RunSpanStore for tests (Ref operations cannot fail). */
export const memoryRunSpanStore: Layer.Layer<RunSpanStore, never, MemoryTables> = Layer.effect(
  RunSpanStore,
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    return RunSpanStore.of({
      append: ({ spans, ...lease }) =>
        Ref.modify(tables, (current): [number | undefined, Tables] => {
          if (!holdsLease(current.runs.get(lease.id), lease)) return [undefined, current];
          const all: Array<RunSpan> = [...(current.spans.get(lease.id) ?? [])];
          for (const span of spans) {
            const known = all.some(
              (each) => each.traceId === span.traceId && each.spanId === span.spanId,
            );
            if (known) continue;
            all.push({ ...span, runId: lease.id, seq: all.length + 1, attempt: lease.attempt });
          }
          return [all.length, { ...current, spans: new Map(current.spans).set(lease.id, all) }];
        }),
      list: (runId, { after, limit }) =>
        Ref.get(tables).pipe(
          Effect.map((current) =>
            (current.spans.get(runId) ?? []).filter((span) => span.seq > after).slice(0, limit),
          ),
        ),
      lastSeq: (runId) =>
        Ref.get(tables).pipe(Effect.map((current) => current.spans.get(runId)?.length ?? 0)),
    });
  }),
);
