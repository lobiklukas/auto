import { Effect, Layer, Ref } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { Run } from "../../domain/Run.ts";
import { AutomationStore } from "../stores.ts";
import { MemoryTables, type Tables } from "./tables.ts";

/** In-memory AutomationStore for tests (Ref operations cannot fail). */
export const memoryAutomationStore: Layer.Layer<AutomationStore, never, MemoryTables> =
  Layer.effect(
    AutomationStore,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const put = (current: Tables, automation: Automation): Tables => ({
        ...current,
        automations: new Map(current.automations).set(automation.id, automation),
      });
      return AutomationStore.of({
        insert: (automation) => Ref.update(tables, (current) => put(current, automation)),
        update: (automation) =>
          Ref.modify(tables, (current): [boolean, Tables] =>
            current.automations.has(automation.id)
              ? [true, put(current, automation)]
              : [false, current],
          ),
        list: () =>
          Ref.get(tables).pipe(
            Effect.map((current) =>
              [...current.automations.values()].sort((a, b) =>
                a.createdAt < b.createdAt ? 1 : -1,
              ),
            ),
          ),
        get: (id) => Ref.get(tables).pipe(Effect.map((current) => current.automations.get(id))),
        remove: ({ id, finishedAt }) =>
          Ref.modify(tables, (current): [boolean, Tables] => {
            if (!current.automations.has(id)) return [false, current];
            const automations = new Map(current.automations);
            automations.delete(id);
            const runs = new Map(current.runs);
            for (const run of current.runs.values()) {
              if (run.automationId === id && run.status === "queued") {
                const cancelled: Run = {
                  ...run,
                  status: "cancelled",
                  cancelRequested: true,
                  finishedAt,
                };
                runs.set(run.id, cancelled);
              }
            }
            const schedule = new Map(current.schedule);
            schedule.delete(id);
            return [true, { ...current, automations, runs, schedule }];
          }),
      });
    }),
  );
