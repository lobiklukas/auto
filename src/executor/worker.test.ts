import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Layer, Schedule } from "effect";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
  shippedText,
  TEST_PORT_RANGE_START,
  testSettings,
  testWorkerSettings,
  workflowRepo,
} from "./testing.ts";
import { runWorker } from "./worker.ts";

describe("runWorker", () => {
  it.live("runs claimed runs side by side, each on a port block of its own slot", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-worker-" });
      const repo = yield* workflowRepo({ run: 'echo "port=$AUTO_PORT_BASE"; sleep 0.3' });
      const [a, b, c] = ["a", "b", "c"].map((suffix) =>
        claimedRun({ repo, runId: `run_0000000000000000000000000${suffix}` }),
      );
      if (a === undefined || b === undefined || c === undefined) return expect.unreachable();
      const client = yield* fakeExecutorClient({ claims: [[a, b], [c]] });

      const worker = yield* runWorker.pipe(
        Effect.provide(
          Layer.merge(
            executorLayer(testSettings(root), client.layer),
            testWorkerSettings({ slots: 2 }),
          ),
        ),
        Effect.forkScoped,
      );
      const calls = yield* client.calls.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("50 millis"),
          until: (all) => finishes(all).length === 3,
        }),
        Effect.timeout("10 seconds"),
      );
      yield* Fiber.interrupt(worker);

      const portOf = (claimed: typeof a) =>
        shippedText(
          calls.filter((call) => call._tag === "Logs" && call.runId === claimed.run.id),
          "stdout",
        );
      const blocks = [`port=${TEST_PORT_RANGE_START}\n`, `port=${TEST_PORT_RANGE_START + 100}\n`];
      // The first two run at once, so they hold different slots; the third reuses a freed one.
      expect([portOf(a), portOf(b)].sort()).toEqual(blocks);
      expect(blocks).toContain(portOf(c));
      expect(finishes(calls).every((call) => call.outcome.status === "succeeded")).toBe(true);
      const claims = calls.flatMap((call) => (call._tag === "Claim" ? [call.slots] : []));
      expect(claims[0]).toBe(2);
      expect(claims.every((slots) => slots >= 1 && slots <= 2)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("starts a run's next attempt only once its last attempt here has stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-worker-" });
      // Attempt 1 loses its lease while it runs, and takes half a second to stop.
      const repo = yield* workflowRepo({
        run: [
          'echo "start $AUTO_ATTEMPT" >> "$AUTO_STATE_DIR/attempts"',
          '[ "$AUTO_ATTEMPT" = 1 ] || exit 0',
          'trap \'sleep 0.5; echo "stopped 1" >> "$AUTO_STATE_DIR/attempts"; exit 1\' TERM',
          "sleep 10 & wait",
        ].join("\n"),
      });
      const first = claimedRun({ repo, attempt: 1, leaseMs: 300 });
      const second = claimedRun({ repo, attempt: 2 });
      const client = yield* fakeExecutorClient({
        claims: [[first], [second]],
        heartbeat: (beat) => (beat === 3 ? "lost" : "ok"),
      });

      const worker = yield* runWorker.pipe(
        Effect.provide(
          Layer.merge(executorLayer(testSettings(root), client.layer), testWorkerSettings()),
        ),
        Effect.forkScoped,
      );
      yield* client.calls.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("50 millis"),
          until: (all) => finishes(all).length === 1,
        }),
        Effect.timeout("10 seconds"),
      );
      yield* Fiber.interrupt(worker);

      const attempts = yield* fs.readFileString(`${root}/state/${first.run.id}/attempts`);
      expect(attempts).toBe("start 1\nstopped 1\nstart 2\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
