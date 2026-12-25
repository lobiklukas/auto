import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { AutoClientError } from "../../client/AutoClient.ts";
import { testLogChunk, testRun, testSpan } from "../../domain/testing.ts";
import type { Run, RunLogPage } from "../../domain/Run.ts";
import type { RunSpan } from "../../domain/Span.ts";
import { followRun } from "./FollowRun.ts";

/** A server whose run moves through `polls`, one per read; it records each `after` asked for. `recorded` is its trace. */
const scripted = (
  polls: ReadonlyArray<{ readonly run: Run | "unreachable"; readonly page: RunLogPage }>,
  recorded: ReadonlyArray<RunSpan> = [],
) => {
  const asked: Array<number> = [];
  let poll = 0;
  const client = {
    getRun: () =>
      Effect.suspend(() => {
        const current = polls[Math.min(poll, polls.length - 1)];
        if (current === undefined || current.run === "unreachable") {
          poll += 1;
          return Effect.fail(
            new AutoClientError({ message: "unreachable", status: null, code: "Unreachable" }),
          );
        }
        return Effect.succeed(current.run);
      }),
    getRunLogs: (_: string, after: number) =>
      Effect.suspend(() => {
        asked.push(after);
        const current = polls[Math.min(poll, polls.length - 1)];
        poll += 1;
        return current === undefined ? Effect.die("no poll left") : Effect.succeed(current.page);
      }),
    // One span a page, so a poll has to read on to the last one.
    getRunSpans: (_: string, after: number) =>
      Effect.succeed({
        spans: recorded.filter((span) => span.seq > after).slice(0, 1),
        lastSeq: recorded.length,
        done: true,
      }),
  };
  return { client, asked };
};

describe("followRun", () => {
  it.effect("reads the chunks and spans past the last ones each second until the run is done", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const succeeded = testRun({ status: "succeeded" });
      const first = testLogChunk(1, "one\n");
      const second = testLogChunk(2, "two\n");
      const spans = [testSpan(1, "child"), testSpan(2, "root")];
      const { client, asked } = scripted(
        [
          { run: running, page: { chunks: [first], lastSeq: 1, done: false } },
          { run: succeeded, page: { chunks: [first, second], lastSeq: 2, done: true } },
        ],
        spans,
      );
      const fiber = yield* Effect.forkChild(Stream.runCollect(followRun(client, running.id)));
      yield* TestClock.adjust("1 second");
      const states = yield* Fiber.join(fiber);
      assert.deepStrictEqual(states, [
        { run: running, logs: [first], spans, done: false },
        { run: succeeded, logs: [first, second], spans, done: true },
      ]);
      assert.deepStrictEqual(asked, [0, 1]);
    }),
  );

  it.effect("rides out a server it cannot reach", () =>
    Effect.gen(function* () {
      const succeeded = testRun({ status: "succeeded" });
      const done = { chunks: [], lastSeq: 0, done: true };
      const { client } = scripted([
        { run: "unreachable", page: done },
        { run: succeeded, page: done },
      ]);
      const fiber = yield* Effect.forkChild(Stream.runCollect(followRun(client, succeeded.id)));
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(yield* Fiber.join(fiber), [
        { run: succeeded, logs: [], spans: [], done: true },
      ]);
    }),
  );
});
