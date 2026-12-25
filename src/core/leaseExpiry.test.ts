import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { RunStorageError } from "../domain/Run.ts";
import { Automations } from "./automations.ts";
import { expireLeasesPeriodically } from "./leaseExpiry.ts";
import { RunQueue, RunQueueConfig } from "./runQueue.ts";
import { Runs } from "./runs.ts";
import { testCore } from "./testing.ts";

const LEASE_MS = 30_000;

describe("expireLeasesPeriodically", () => {
  it.effect("requeues a lost run with no claim, within one and a half leases", () =>
    Effect.gen(function* () {
      const automation = yield* (yield* Automations).create({
        name: "a",
        repo: "examples/hello-auto",
      });
      const runs = yield* Runs;
      const { run } = yield* runs.enqueue({
        automation,
        event: {},
        dedupeKey: null,
        deliveryId: null,
      });
      expect(yield* (yield* RunQueue).claim({ workerId: "lost", slots: 1 })).toHaveLength(1);

      yield* Effect.forkScoped(expireLeasesPeriodically);
      yield* TestClock.adjust(LEASE_MS);
      expect((yield* runs.get(run.id)).status).toBe("running");
      yield* TestClock.adjust(LEASE_MS / 2);
      expect(yield* runs.get(run.id)).toMatchObject({
        status: "queued",
        workerId: null,
        attempt: 1,
      });
    }).pipe(Effect.scoped, Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("keeps its timer after a pass dies or fails", () =>
    Effect.gen(function* () {
      const passes = yield* Ref.make(0);
      const unused = Effect.die(new Error("not used by the timer"));
      const queue = RunQueue.of({
        claim: () => unused,
        heartbeat: () => unused,
        appendLogs: () => unused,
        appendSpans: () => unused,
        finish: () => unused,
        expireLeases: () =>
          Ref.updateAndGet(passes, (n) => n + 1).pipe(
            Effect.flatMap((n) =>
              n === 1
                ? Effect.die(new Error("boom"))
                : n === 2
                  ? Effect.fail(new RunStorageError({ message: "database is locked" }))
                  : Effect.succeed({ requeued: [], interrupted: [], cancelled: [] }),
            ),
          ),
      });
      yield* expireLeasesPeriodically.pipe(
        Effect.provideService(RunQueue, queue),
        Effect.provideService(RunQueueConfig, { leaseMs: LEASE_MS }),
        Effect.forkScoped,
      );
      yield* TestClock.adjust(LEASE_MS);
      expect(yield* Ref.get(passes)).toBe(3);
    }).pipe(Effect.scoped),
  );
});
