/**
 * The pull loop: every poll it claims up to its free slots and runs each
 * claimed run in a fiber of its own, holding a slot (and its port block)
 * until the run ends.
 */
import { Clock, Effect, FiberSet, Option, Queue, Schedule } from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";
import { ExecutorClient } from "./client.ts";
import { executeRun } from "./execute.ts";
import { ExecutorSettings } from "./settings.ts";

export const runWorker = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const client = yield* ExecutorClient;
  const fibers = yield* FiberSet.make();
  /** The free slot numbers; a run takes one and gives it back when it ends. */
  const freeSlots = yield* Queue.bounded<number>(settings.slots);
  yield* Queue.offerAll(
    freeSlots,
    Array.from({ length: settings.slots }, (_, slot) => slot),
  );

  // Never waits for a slot: a run held back would run after its lease expired and another worker took it.
  const start = Effect.fn("runWorker.start")(function* (claimed: ClaimedRun, claimSentAt: number) {
    const slot = yield* Queue.poll(freeSlots);
    if (Option.isNone(slot)) {
      return yield* Effect.logWarning(`no free slot for ${claimed.run.id}; its lease will expire`);
    }
    yield* FiberSet.run(
      fibers,
      executeRun(claimed, slot.value, claimSentAt).pipe(
        Effect.ensuring(Queue.offer(freeSlots, slot.value)),
      ),
    );
  });

  const pass = Effect.fn("runWorker.pass")(
    function* () {
      const free = yield* Queue.size(freeSlots);
      if (free <= 0) return;
      // The server starts each lease when it handles the claim, so no earlier than this.
      const claimSentAt = yield* Clock.currentTimeMillis;
      const claimed = yield* client.claim(free);
      yield* Effect.forEach(claimed, (run) => start(run, claimSentAt), { discard: true });
    },
    Effect.catch((error) => Effect.logWarning(`claim failed: ${error.message}`)),
  );

  yield* Effect.log(
    `auto executor ${settings.workerId} polling ${settings.apiUrl} with ${settings.slots} slots`,
  );
  return yield* pass().pipe(Effect.repeat(Schedule.spaced(settings.pollInterval)));
});
