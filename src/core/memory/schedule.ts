import { Effect, Layer, Ref } from "effect";
import { ScheduleStore } from "../stores.ts";
import { MemoryTables, type Tables } from "./tables.ts";

/** In-memory ScheduleStore for tests (Ref operations cannot fail). */
export const memoryScheduleStore: Layer.Layer<ScheduleStore, never, MemoryTables> = Layer.effect(
  ScheduleStore,
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    return ScheduleStore.of({
      claimSlot: ({ automationId, slot }) =>
        Ref.modify(tables, (current): [boolean, Tables] => {
          const lastSlot = current.schedule.get(automationId);
          if (lastSlot !== undefined && lastSlot >= slot) return [false, current];
          return [
            true,
            { ...current, schedule: new Map(current.schedule).set(automationId, slot) },
          ];
        }),
      get: (automationId) =>
        Ref.get(tables).pipe(
          Effect.map((current) => {
            const lastSlot = current.schedule.get(automationId);
            return lastSlot === undefined ? undefined : { automationId, lastSlot };
          }),
        ),
    });
  }),
);
