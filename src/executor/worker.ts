/**
 * The pull loop: every poll it claims up to its free slots and runs each
 * claimed run in a fiber of its own, holding a slot (and its port block)
 * until the run ends. A janitor beside it removes what runs it no longer
 * holds left behind.
 */
import { Clock, Effect, FiberSet, Option, Queue, Ref, Schedule } from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";
import type { RunId } from "../domain/Ids.ts";
import { ExecutorClient } from "./client.ts";
import { executeRun } from "./execute.ts";
import { runJanitor } from "./janitor.ts";
import { ExecutorSettings, WorkerSettings } from "./settings.ts";

export const runWorker = Effect.gen(function* () {
  const { apiUrl, workerId } = yield* ExecutorSettings;
  const { slots, pollInterval } = yield* WorkerSettings;
  const client = yield* ExecutorClient;
  /** The runs this worker executes now; the janitor leaves their resources alone. */
  const held = yield* Ref.make<ReadonlySet<RunId>>(new Set());
  const fibers = yield* FiberSet.make();
  /** The free slot numbers; a run takes one and gives it back when it ends. */
  const freeSlots = yield* Queue.bounded<number>(slots);
  yield* Queue.offerAll(
    freeSlots,
    Array.from({ length: slots }, (_, slot) => slot),
  );

  // Never waits for a slot: a run held back would run after its lease expired and another worker took it.
  const start = Effect.fn("runWorker.start")(function* (claimed: ClaimedRun, claimSentAt: number) {
    const slot = yield* Queue.poll(freeSlots);
    if (Option.isNone(slot)) {
      return yield* Effect.logWarning(`no free slot for ${claimed.run.id}; its lease will expire`);
    }
    const runId = claimed.run.id;
    yield* Ref.update(held, (runs) => new Set(runs).add(runId));
    yield* FiberSet.run(
      fibers,
      executeRun(claimed, slot.value, claimSentAt).pipe(
        Effect.ensuring(
          Ref.update(held, (runs) => new Set([...runs].filter((id) => id !== runId))).pipe(
            Effect.andThen(Queue.offer(freeSlots, slot.value)),
          ),
        ),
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

  yield* runJanitor(Ref.get(held)).pipe(Effect.forkScoped);

  yield* Effect.log(`auto executor ${workerId} polling ${apiUrl} with ${slots} slots`);
  return yield* pass().pipe(Effect.repeat(Schedule.spaced(pollInterval)));
});
