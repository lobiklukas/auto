import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";
import {
  type LogChunkInput,
  MAX_LOG_CHUNK_CHARS,
  MAX_LOG_CHUNKS_PER_REQUEST,
} from "../domain/Executor.ts";
import { FINAL_FLUSH_TIMEOUT, makeLogShipper, maskSecrets, splitText } from "./logShipper.ts";

type Batch = ReadonlyArray<LogChunkInput>;

/** A shipper over a recording `send`; `failing` makes every send fail while it is true. */
const recordingShipper = (options: { readonly secrets?: ReadonlyArray<string> } = {}) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<Batch>>([]);
    const failing = yield* Ref.make(false);
    const scope = yield* Scope.make();
    const shipper = yield* makeLogShipper({
      send: (chunks) =>
        Ref.get(failing).pipe(
          Effect.flatMap((fail) =>
            fail ? Effect.fail("server down") : Ref.update(sent, (all) => [...all, chunks]),
          ),
        ),
      secrets: options.secrets ?? [],
      interval: "1 second",
    }).pipe(Scope.provide(scope));
    return { shipper, sent: Ref.get(sent), failing, scope };
  });

const stdout = (text: string): LogChunkInput => ({ stream: "stdout", text });

describe("maskSecrets", () => {
  it("masks each secret and each line of a multi-line one, longest first", () => {
    expect(maskSecrets("a=abc b=abcdef c=x\ny d=y", ["abc", "abcdef", "x\ny"])).toBe(
      "a=*** b=*** c=*** d=***",
    );
  });
});

describe("splitText", () => {
  it("cuts text into pieces of at most the size, never inside a surrogate pair", () => {
    expect(splitText("", 4)).toEqual([""]);
    expect(splitText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    // "😀" is two UTF-16 code units; a piece that would end on its first one stops before it.
    expect(splitText("abc😀de", 4)).toEqual(["abc", "😀de"]);
  });
});

describe("makeLogShipper", () => {
  it.effect("ships what was pushed once per interval, merged per stream", () =>
    Effect.gen(function* () {
      const { shipper, sent } = yield* recordingShipper({ secrets: ["s3cret"] });
      yield* shipper.push(stdout("one "));
      yield* shipper.push(stdout("s3cret\n"));
      yield* shipper.push({ stream: "stderr", text: "oops\n" });
      expect(yield* sent).toEqual([]);

      yield* TestClock.adjust("1 second");
      expect(yield* sent).toEqual([[stdout("one ***\n"), { stream: "stderr", text: "oops\n" }]]);

      yield* TestClock.adjust("1 second");
      expect(yield* sent).toHaveLength(1);
    }),
  );

  it.effect(
    "puts a failed batch back in front of later output and ships it on the next flush",
    () =>
      Effect.gen(function* () {
        const { shipper, sent, failing } = yield* recordingShipper();
        yield* Ref.set(failing, true);
        yield* shipper.push(stdout("first\n"));
        yield* TestClock.adjust("1 second");
        expect(yield* sent).toEqual([]);

        yield* shipper.push({ stream: "stderr", text: "second\n" });
        yield* Ref.set(failing, false);
        yield* TestClock.adjust("1 second");
        expect(yield* sent).toEqual([[stdout("first\n"), { stream: "stderr", text: "second\n" }]]);
      }),
  );

  it.effect(
    "starts a new chunk past the chunk size and splits a flush into request-sized batches",
    () =>
      Effect.gen(function* () {
        const { shipper, sent } = yield* recordingShipper();
        const half = "x".repeat(MAX_LOG_CHUNK_CHARS / 2);
        yield* shipper.push(stdout(half));
        yield* shipper.push(stdout(half));
        yield* shipper.push(stdout("y"));
        yield* shipper.flush;
        expect((yield* sent).flat()).toEqual([stdout(half + half), stdout("y")]);

        const many = MAX_LOG_CHUNKS_PER_REQUEST + 5;
        for (let index = 0; index < many; index += 1) {
          yield* shipper.push({ stream: index % 2 === 0 ? "stdout" : "stderr", text: `${index}` });
        }
        yield* shipper.flush;
        expect((yield* sent).slice(1).map((batch) => batch.length)).toEqual([
          MAX_LOG_CHUNKS_PER_REQUEST,
          5,
        ]);
      }),
  );

  it.effect("splits a line longer than the chunk size into chunks the server accepts", () =>
    Effect.gen(function* () {
      const { shipper, sent } = yield* recordingShipper({ secrets: ["s3cret"] });
      const line = `${"x".repeat(MAX_LOG_CHUNK_CHARS - 3)}s3cret${"y".repeat(MAX_LOG_CHUNK_CHARS * 2)}\n`;
      yield* shipper.push(stdout(line));
      yield* shipper.push(stdout("next\n"));
      yield* shipper.flush;
      const chunks = (yield* sent).flat();
      expect(chunks.every((chunk) => chunk.text.length <= MAX_LOG_CHUNK_CHARS)).toBe(true);
      expect(chunks.map((chunk) => chunk.text).join("")).toBe(
        `${line.replace("s3cret", "***")}next\n`,
      );
      // Three full chunks, then the rest of the line merged with the next one.
      expect(chunks.map((chunk) => chunk.text.length)).toEqual([
        MAX_LOG_CHUNK_CHARS,
        MAX_LOG_CHUNK_CHARS,
        MAX_LOG_CHUNK_CHARS,
        "\nnext\n".length,
      ]);
    }),
  );

  it.effect("flushes when its scope closes, and gives up on a send that never answers", () =>
    Effect.gen(function* () {
      const { shipper, sent, scope } = yield* recordingShipper();
      yield* shipper.push(stdout("last words\n"));
      yield* Scope.close(scope, Exit.void);
      expect(yield* sent).toEqual([[stdout("last words\n")]]);

      const stalled = yield* Scope.make();
      const stuck = yield* makeLogShipper({
        send: () => Effect.never,
        secrets: [],
        interval: "1 hour",
      }).pipe(Scope.provide(stalled));
      yield* stuck.push(stdout("never shipped\n"));
      const closing = yield* Scope.close(stalled, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust(FINAL_FLUSH_TIMEOUT);
      yield* Fiber.join(closing);
    }),
  );
});
