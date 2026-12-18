import { Effect, Layer, Ref } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import { AutomationStore } from "../stores.ts";

/** In-memory AutomationStore for tests (Ref operations cannot fail). */
export const memoryAutomationStore: Layer.Layer<AutomationStore> = Layer.effect(
  AutomationStore,
  Effect.gen(function* () {
    const rows = yield* Ref.make(new Map<string, Automation>());
    const put = (automation: Automation) =>
      Ref.update(rows, (map) => new Map(map).set(automation.id, automation));
    return AutomationStore.of({
      insert: put,
      update: put,
      list: () =>
        Ref.get(rows).pipe(
          Effect.map((map) =>
            [...map.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
          ),
        ),
      get: (id) => Ref.get(rows).pipe(Effect.map((map) => map.get(id))),
      remove: (id) =>
        Ref.update(rows, (map) => {
          const next = new Map(map);
          next.delete(id);
          return next;
        }),
    });
  }),
);
