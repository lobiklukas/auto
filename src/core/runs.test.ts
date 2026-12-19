import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import type { DedupePolicy } from "../domain/Automation.ts";
import { RunId } from "../domain/Ids.ts";
import type { FinishStatus } from "../domain/Run.ts";
import { Automations } from "./automations.ts";
import { RunQueue } from "./runQueue.ts";
import { Runs } from "./runs.ts";
import { testCore } from "./testing.ts";

const setup = (dedupe: DedupePolicy) =>
  Effect.gen(function* () {
    const automation = yield* (yield* Automations).create({
      name: "dedupe",
      repo: "examples/hello-auto",
      dedupe,
      concurrency: 4,
    });
    const runs = yield* Runs;
    // Each run is queued a millisecond after the previous one, so "newest first" is defined.
    const enqueue = (dedupeKey: string | null) =>
      runs
        .enqueue({ automation, event: { dedupeKey }, dedupeKey, deliveryId: null })
        .pipe(Effect.tap(() => TestClock.adjust(1)));
    /** Claims every queued run and finishes it with `status`. */
    const finishAll = (status: FinishStatus) =>
      Effect.gen(function* () {
        const queue = yield* RunQueue;
        for (const claimed of yield* queue.claim({ workerId: "w", slots: 10 })) {
          yield* queue.finish(claimed.run.id, {
            workerId: "w",
            attempt: claimed.run.attempt,
            status,
            exitCode: null,
            error: null,
            result: null,
          });
        }
      });
    return { enqueue, finishAll, runs };
  });

describe("Runs.enqueue dedupe", () => {
  it.effect("active: returns the queued or running run with the same key", () =>
    Effect.gen(function* () {
      const { enqueue, finishAll } = yield* setup("active");
      const first = yield* enqueue("sentry:1");
      expect(first.duplicate).toBe(false);
      const again = yield* enqueue("sentry:1");
      expect(again).toEqual({ run: first.run, duplicate: true });
      expect((yield* enqueue("sentry:2")).duplicate).toBe(false);

      yield* finishAll("succeeded");
      const afterSuccess = yield* enqueue("sentry:1");
      expect(afterSuccess.duplicate).toBe(false);
      expect(afterSuccess.run.id).not.toBe(first.run.id);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("active-or-succeeded: also returns a succeeded run, but not a failed one", () =>
    Effect.gen(function* () {
      const { enqueue, finishAll } = yield* setup("active-or-succeeded");
      const succeeded = yield* enqueue("a");
      yield* finishAll("succeeded");
      expect(yield* enqueue("a")).toEqual({
        run: expect.objectContaining({ id: succeeded.run.id, status: "succeeded" }),
        duplicate: true,
      });

      yield* enqueue("b");
      yield* finishAll("failed");
      expect((yield* enqueue("b")).duplicate).toBe(false);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("none, or a null key: never deduplicates", () =>
    Effect.gen(function* () {
      const none = yield* setup("none");
      yield* none.enqueue("k");
      expect((yield* none.enqueue("k")).duplicate).toBe(false);

      const active = yield* setup("active");
      yield* active.enqueue(null);
      expect((yield* active.enqueue(null)).duplicate).toBe(false);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("copies maxAttempts from the automation and starts at attempt 0", () =>
    Effect.gen(function* () {
      const { enqueue } = yield* setup("none");
      const { run } = yield* enqueue(null);
      expect(run).toMatchObject({
        status: "queued",
        attempt: 0,
        maxAttempts: 3,
        cancelRequested: false,
      });
    }).pipe(Effect.provide(testCore())),
  );
});

describe("Runs.retry", () => {
  it.effect("queues a new run with the same event, skipping dedupe, for finished runs only", () =>
    Effect.gen(function* () {
      const { enqueue, finishAll, runs } = yield* setup("active-or-succeeded");
      const { run } = yield* enqueue("key");
      const early = yield* Effect.flip(runs.retry(run.id));
      expect(early._tag).toBe("InvalidRunState");

      yield* finishAll("succeeded");
      const retried = yield* runs.retry(run.id);
      expect(retried.id).not.toBe(run.id);
      expect(retried).toMatchObject({
        status: "queued",
        attempt: 0,
        event: run.event,
        dedupeKey: "key",
      });
      expect((yield* runs.list({})).map((entry) => entry.id)).toEqual([retried.id, run.id]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("lists newest first with filters and a limit", () =>
    Effect.gen(function* () {
      const { enqueue, finishAll, runs } = yield* setup("none");
      yield* enqueue(null);
      yield* finishAll("failed");
      yield* enqueue(null);
      expect((yield* runs.list({ status: "failed" })).map((run) => run.status)).toEqual(["failed"]);
      expect(yield* runs.list({ limit: 1 })).toHaveLength(1);
      expect((yield* Effect.flip(runs.get(RunId.make(`run_${"0".repeat(26)}`))))._tag).toBe(
        "RunNotFound",
      );
    }).pipe(Effect.provide(testCore())),
  );
});
