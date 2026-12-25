import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { RunQueue } from "../../core/runQueue.ts";
import { HookResponse } from "../../domain/Delivery.ts";
import type { FinishStatus } from "../../domain/Run.ts";
import { Run, RunLogChunk } from "../../domain/Run.ts";
import { RunSpan, type Span } from "../../domain/Span.ts";
import { testSpan } from "../../domain/testing.ts";
import { POLL_INTERVAL } from "./runs.ts";
import { cliTestLayer, ErrorOutput, jsonLinesOf, jsonOf, runAuto } from "../testing.ts";

const WORKER = "test-worker";

const createHello = runAuto(["automations", "apply", "-f", "-"], {
  stdin: JSON.stringify({ name: "hello", repo: "examples/hello-auto" }),
});

const triggerHello = (event: unknown) =>
  runAuto(["trigger", "hello", "--event", "-"], { stdin: JSON.stringify(event) }).pipe(
    Effect.map((result) => jsonOf(HookResponse, result)),
  );

/** Claims the queued run, writes `lines` to stdout and finishes it as a worker would. */
const work = (
  lines: ReadonlyArray<string>,
  status: FinishStatus = "succeeded",
  spans: ReadonlyArray<Span> = [],
) =>
  Effect.gen(function* () {
    const queue = yield* RunQueue;
    const [claimed] = yield* queue.claim({ workerId: WORKER, slots: 1 });
    if (claimed === undefined) return yield* Effect.die(new Error("nothing to claim"));
    const id = claimed.run.id;
    const lease = { workerId: WORKER, attempt: claimed.run.attempt };
    for (const text of lines) {
      yield* queue.appendLogs(id, lease, [{ stream: "stdout", text }]);
    }
    yield* queue.appendSpans(id, lease, spans);
    yield* queue.appendLogs(id, lease, [{ stream: "system", text: "run: done\n" }]);
    yield* queue.finish(id, {
      ...lease,
      status,
      exitCode: status === "succeeded" ? 0 : 1,
      error: status === "succeeded" ? null : "workflow exited with code 1",
      result: null,
    });
  });

/**
 * Waits (on the live clock, as the in-process API answers on promises) until
 * `count` commands sleep until their next poll, so the work that follows
 * happens while they follow.
 */
const untilPolling = (count: number) =>
  TestClock.testClockWith((clock) => {
    const polling = () => {
      const { timestamp, sleeps } = clock.stateUnsafe();
      return (
        sleeps.filter(([wakeAt]) => wakeAt === timestamp + Duration.toMillis(POLL_INTERVAL))
          .length >= count
      );
    };
    return TestClock.withLive(Effect.sleep("1 millis")).pipe(Effect.repeat({ until: polling }));
  });

describe("auto runs", () => {
  it.effect("trigger queues a run that runs list, get, cancel and retry see", () =>
    Effect.gen(function* () {
      yield* createHello;
      const { delivery, run } = yield* triggerHello({ name: "auto" });
      assert.strictEqual(delivery.status, "accepted");
      if (run === null) return assert.fail("no run");
      assert.deepStrictEqual([run.status, run.event], ["queued", { name: "auto" }]);

      const listed = jsonOf(
        Schema.Array(Run),
        yield* runAuto(["runs", "list", "--automation", "hello"]),
      );
      assert.deepStrictEqual(
        listed.map((each) => each.id),
        [run.id],
      );
      assert.strictEqual(jsonOf(Run, yield* runAuto(["runs", "get", run.id])).id, run.id);
      assert.strictEqual(
        jsonOf(Run, yield* runAuto(["runs", "cancel", run.id])).status,
        "cancelled",
      );
      const retried = jsonOf(Run, yield* runAuto(["runs", "retry", run.id]));
      assert.deepStrictEqual([retried.status, retried.event], ["queued", { name: "auto" }]);
      const queued = yield* runAuto(["runs", "list", "--status", "queued"]);
      assert.deepStrictEqual(
        jsonOf(Schema.Array(Run), queued).map((each) => each.id),
        [retried.id],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("logs prints one chunk per line as JSON, and the text on a terminal", () =>
    Effect.gen(function* () {
      yield* createHello;
      const { run } = yield* triggerHello({ name: "auto" });
      yield* work(["hola, auto!\n"]);
      const id = run?.id ?? "";

      const chunks = jsonLinesOf(RunLogChunk, yield* runAuto(["runs", "logs", id]));
      assert.deepStrictEqual(
        chunks.map((chunk) => [chunk.seq, chunk.stream, chunk.text]),
        [
          [1, "stdout", "hola, auto!\n"],
          [2, "system", "run: done\n"],
        ],
      );
      const after = jsonLinesOf(RunLogChunk, yield* runAuto(["runs", "logs", id, "--after", "1"]));
      assert.deepStrictEqual(
        after.map((chunk) => chunk.seq),
        [2],
      );

      const human = yield* runAuto(["runs", "logs", id], { tty: true });
      assert.deepStrictEqual([human.stdout, human.stderr], ["hola, auto!\n", "auto: run: done\n"]);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("trace prints the spans as JSON, and as a tree on a terminal", () =>
    Effect.gen(function* () {
      yield* createHello;
      const { run } = yield* triggerHello({ name: "auto" });
      const id = run?.id ?? "";
      const none = yield* runAuto(["runs", "trace", id], { tty: true });
      assert.strictEqual(none.stdout, "(no trace)\n");

      yield* work([], "succeeded", [
        testSpan(1, "child", {
          parentSpanId: "root",
          startMs: 50,
          durationMs: 50,
          status: "error",
          statusMessage: "boom",
        }),
        testSpan(2, "root"),
      ]);
      const spans = jsonOf(Schema.Array(RunSpan), yield* runAuto(["runs", "trace", id]));
      assert.deepStrictEqual(
        spans.map((span) => [span.runId, span.seq, span.name]),
        [
          [id, 1, "child"],
          [id, 2, "root"],
        ],
      );
      const human = yield* runAuto(["runs", "trace", id], { tty: true });
      assert.deepStrictEqual(human.stdout.split("\n"), [
        "2 spans · 100 ms",
        `root     100 ms  ${"▇".repeat(24)}`,
        `  child   50 ms  ${"·".repeat(12)}${"▇".repeat(12)}  ERROR boom`,
        "",
      ]);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("logs -f follows until the run is finished, and wait exits with its outcome", () =>
    Effect.gen(function* () {
      yield* createHello;
      const first = yield* triggerHello({ name: "one" });
      const id = first.run?.id ?? "";
      const following = yield* runAuto(["runs", "logs", id, "-f"]).pipe(Effect.forkChild);
      const waiting = yield* runAuto(["runs", "wait", id]).pipe(Effect.forkChild);
      yield* untilPolling(2);
      yield* work(["line 1\n", "line 2\n"]);
      yield* TestClock.adjust(POLL_INTERVAL);

      const followed = jsonLinesOf(RunLogChunk, yield* Fiber.join(following));
      assert.deepStrictEqual(
        followed.map((chunk) => chunk.text),
        ["line 1\n", "line 2\n", "run: done\n"],
      );
      const waited = yield* Fiber.join(waiting);
      assert.strictEqual(waited.exitCode, 0);
      assert.strictEqual(jsonOf(Run, waited).status, "succeeded");

      const second = yield* triggerHello({ name: "two" });
      yield* work([], "failed");
      const failed = yield* runAuto(["runs", "wait", second.run?.id ?? ""]);
      assert.strictEqual(failed.exitCode, 1);
      assert.strictEqual(jsonOf(ErrorOutput, failed, "stderr").code, "RunNotSucceeded");

      const third = yield* triggerHello({ name: "three" });
      yield* runAuto(["runs", "cancel", third.run?.id ?? ""]);
      assert.strictEqual((yield* runAuto(["runs", "wait", third.run?.id ?? ""])).exitCode, 5);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("an unknown run is 3, a malformed id is 2", () =>
    Effect.gen(function* () {
      yield* createHello;
      const unknown = yield* runAuto(["runs", "get", "run_00000000000000000000000000"]);
      assert.deepStrictEqual(
        [unknown.exitCode, jsonOf(ErrorOutput, unknown, "stderr").code],
        [3, "RunNotFound"],
      );
      assert.strictEqual((yield* runAuto(["runs", "get", "nope"])).exitCode, 2);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
