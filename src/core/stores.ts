/** Storage contracts and memory implementations for automations and runs. */
import { Context, Effect, Layer, Ref } from "effect";
import type { Automation } from "../domain/Automation.ts";
import type { AutomationId, RunId } from "../domain/Ids.ts";
import type { Run } from "../domain/Run.ts";
import type { AutomationStorageError } from "../domain/Automation.ts";
import type { RunStorageError } from "../domain/Run.ts";

export type AutomationStoreShape = {
  readonly insert: (automation: Automation) => Effect.Effect<void, AutomationStorageError>;
  readonly list: () => Effect.Effect<ReadonlyArray<Automation>, AutomationStorageError>;
  readonly get: (id: AutomationId) => Effect.Effect<Automation | undefined, AutomationStorageError>;
  readonly remove: (id: AutomationId) => Effect.Effect<void, AutomationStorageError>;
};

export class AutomationStore extends Context.Service<AutomationStore, AutomationStoreShape>()(
  "auto/AutomationStore",
) {}

export type RunStoreShape = {
  readonly insert: (run: Run) => Effect.Effect<void, RunStorageError>;
  readonly update: (run: Run) => Effect.Effect<void, RunStorageError>;
  readonly list: (
    automationId?: AutomationId,
  ) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  readonly get: (id: RunId) => Effect.Effect<Run | undefined, RunStorageError>;
};

export class RunStore extends Context.Service<RunStore, RunStoreShape>()("auto/RunStore") {}

/** In-memory AutomationStore for portable tests (Ref operations cannot fail). */
export const memoryAutomationStore = (): Layer.Layer<AutomationStore> =>
  Layer.effect(
    AutomationStore,
    Effect.gen(function* () {
      const rows = yield* Ref.make(new Map<string, Automation>());
      return AutomationStore.of({
        insert: (automation) =>
          Ref.update(rows, (map) => new Map(map).set(automation.id, automation)),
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

/** In-memory RunStore for portable tests (Ref operations cannot fail). */
export const memoryRunStore = (): Layer.Layer<RunStore> =>
  Layer.effect(
    RunStore,
    Effect.gen(function* () {
      const rows = yield* Ref.make(new Map<string, Run>());
      return RunStore.of({
        insert: (run) => Ref.update(rows, (map) => new Map(map).set(run.id, run)),
        update: (run) => Ref.update(rows, (map) => new Map(map).set(run.id, run)),
        list: (automationId) =>
          Ref.get(rows).pipe(
            Effect.map((map) =>
              [...map.values()]
                .filter((run) => automationId === undefined || run.automationId === automationId)
                .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
            ),
          ),
        get: (id) => Ref.get(rows).pipe(Effect.map((map) => map.get(id))),
      });
    }),
  );
