/**
 * Settles expired leases on a timer, for a long-lived host. Claims settle them
 * too, but with no worker polling a lost run would otherwise stay `running`
 * indefinitely.
 */
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { RunQueue, RunQueueConfig } from "./runQueue.ts";

/** Every half lease, so a lost run is settled at most one and a half leases after its last heartbeat. */
export const expireLeasesPeriodically = Effect.gen(function* () {
  const queue = yield* RunQueue;
  const { leaseMs } = yield* RunQueueConfig;
  const pass = queue.expireLeases().pipe(
    Effect.flatMap(({ requeued, interrupted, cancelled }) =>
      requeued.length + interrupted.length + cancelled.length === 0
        ? Effect.void
        : Effect.logInfo("settled expired leases").pipe(
            Effect.annotateLogs({
              requeued: requeued.length,
              interrupted: interrupted.length,
              cancelled: cancelled.length,
            }),
          ),
    ),
    Effect.catch((error) => Effect.logWarning("could not expire leases", error)),
    // A defect in one pass is logged, not allowed to stop the timer for good.
    Effect.catchDefect((defect) => Effect.logError("expiring leases failed", defect)),
  );
  return yield* pass.pipe(Effect.repeat(Schedule.spaced(leaseMs / 2)));
});
