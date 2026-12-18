/**
 * The pull loop: every poll it claims up to its free slots and runs each
 * claimed run in a fiber of its own, holding a slot (and its port block)
 * until the run ends.
 */
import { Effect, FiberSet, Ref, Schedule } from "effect";
import { ExecutorClient } from "./client.ts";
import { executeRun } from "./execute.ts";
import { ExecutorSettings } from "./settings.ts";

export const runWorker = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const client = yield* ExecutorClient;
  const fibers = yield* FiberSet.make();
  const busy = yield* Ref.make<ReadonlySet<number>>(new Set());

  const takeSlot = Ref.modify(busy, (taken): [number | undefined, ReadonlySet<number>] => {
    for (let slot = 0; slot < settings.slots; slot += 1) {
      if (!taken.has(slot)) return [slot, new Set(taken).add(slot)];
    }
    return [undefined, taken];
  });
  const releaseSlot = (slot: number) =>
    Ref.update(busy, (taken) => new Set([...taken].filter((other) => other !== slot)));

  const pass = Effect.gen(function* () {
    const free = settings.slots - (yield* Ref.get(busy)).size;
    if (free <= 0) return;
    const claimed = yield* client.claim(free);
    for (const run of claimed) {
      const slot = yield* takeSlot;
      if (slot === undefined) {
        yield* Effect.logWarning(`no free slot for ${run.run.id}; its lease will expire`);
        continue;
      }
      yield* FiberSet.run(fibers, executeRun(run, slot).pipe(Effect.ensuring(releaseSlot(slot))));
    }
  }).pipe(Effect.catch((error) => Effect.logWarning(`claim failed: ${error.message}`)));

  yield* Effect.log(
    `auto executor ${settings.workerId} polling ${settings.apiUrl} with ${settings.slots} slots`,
  );
  return yield* pass.pipe(Effect.repeat(Schedule.spaced(settings.pollIntervalMs)));
});
