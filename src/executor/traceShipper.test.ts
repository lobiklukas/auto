import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Ref, Schedule } from "effect";
import { MAX_SPANS_PER_REQUEST } from "../domain/Executor.ts";
import { makeTraceShipper, MAX_SPANS_PER_ATTEMPT, MAX_TRACE_LINE_BYTES } from "./traceShipper.ts";

const line = (...names: ReadonlyArray<string>): string =>
  `${JSON.stringify({
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: names.map((name) => ({
              traceId: "t",
              spanId: name,
              name,
              startTimeUnixNano: "0",
              endTimeUnixNano: "1",
            })),
          },
        ],
      },
    ],
  })}\n`;

/** A shipper over a file in a temp dir; `failing` makes every send fail while it is true. */
const recordingShipper = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-trace-" });
  const file = path.join(dir, "traces-1.jsonl");
  const sent = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([]);
  const notices = yield* Ref.make<ReadonlyArray<string>>([]);
  const failing = yield* Ref.make(false);
  const shipper = yield* makeTraceShipper({
    file,
    send: (spans) =>
      Effect.gen(function* () {
        if (yield* Ref.get(failing)) return yield* Effect.fail("server down");
        yield* Ref.update(sent, (all) => [...all, spans.map((span) => span.name)]);
      }),
    secrets: [],
    interval: "1 second",
    notice: (text) => Ref.update(notices, (all) => [...all, text]),
  });
  const append = (text: string) => fs.writeFileString(file, text, { flag: "a" });
  return {
    fs,
    dir,
    file,
    append,
    shipper,
    sent: Ref.get(sent),
    notices: Ref.get(notices),
    failing,
  };
});

describe("makeTraceShipper", () => {
  it.effect("ships whole lines as they are appended, each once", () =>
    Effect.gen(function* () {
      const { append, shipper, sent, notices } = yield* recordingShipper;
      yield* shipper.flush;
      expect(yield* sent).toEqual([]);

      const second = line("b", "ü");
      yield* append(line("a") + second.slice(0, 20));
      yield* shipper.flush;
      expect(yield* sent).toEqual([["a"]]);
      yield* append(second.slice(20));
      yield* shipper.flush;
      yield* shipper.flush;
      expect(yield* sent).toEqual([["a"], ["b", "ü"]]);
      expect(yield* notices).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("sends again what the server did not take", () =>
    Effect.gen(function* () {
      const { append, shipper, sent, failing } = yield* recordingShipper;
      yield* Ref.set(failing, true);
      yield* append(line("a"));
      yield* shipper.flush;
      yield* Ref.set(failing, false);
      yield* append(line("b"));
      yield* shipper.flush;
      expect(yield* sent).toEqual([["a", "b"]]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("skips lines that are not traces, and says so once", () =>
    Effect.gen(function* () {
      const { append, shipper, sent, notices } = yield* recordingShipper;
      yield* append(`nonsense\n${line("a")}`);
      yield* shipper.flush;
      yield* append("more\n");
      yield* shipper.flush;
      expect(yield* sent).toEqual([["a"]]);
      expect(yield* notices).toEqual([
        "trace incomplete: skipped lines that are not OTLP/JSON traces",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("stops at the span limit, in batches the server accepts", () =>
    Effect.gen(function* () {
      const { append, shipper, sent, notices } = yield* recordingShipper;
      const names = Array.from({ length: MAX_SPANS_PER_ATTEMPT + 1 }, (_, n) => `s${n}`);
      yield* append(names.map((name) => line(name)).join(""));
      yield* shipper.flush;
      yield* append(line("later"));
      yield* shipper.flush;
      const batches = yield* sent;
      expect(batches.flat()).toEqual(names.slice(0, MAX_SPANS_PER_ATTEMPT));
      expect(Math.max(...batches.map((batch) => batch.length))).toBe(MAX_SPANS_PER_REQUEST);
      expect(yield* notices).toEqual([`trace incomplete: over ${MAX_SPANS_PER_ATTEMPT} spans`]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ends the trace at a line over the limit", () =>
    Effect.gen(function* () {
      const { append, shipper, sent, notices } = yield* recordingShipper;
      yield* append(line("a") + "x".repeat(MAX_TRACE_LINE_BYTES));
      yield* shipper.flush;
      yield* shipper.flush;
      expect(yield* sent).toEqual([["a"]]);
      expect(yield* notices).toEqual([
        `trace incomplete: a line is over ${MAX_TRACE_LINE_BYTES} bytes`,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("never follows a symlink the workflow put in place of the file", () =>
    Effect.gen(function* () {
      const { fs, dir, file, shipper, sent, notices } = yield* recordingShipper;
      yield* fs.writeFileString(`${dir}/host.jsonl`, line("host"));
      yield* fs.symlink(`${dir}/host.jsonl`, file);
      yield* shipper.flush;
      expect(yield* sent).toEqual([]);
      expect(yield* notices).toEqual(["trace incomplete: the trace file is not a regular file"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("ships on its interval while the workflow runs", () =>
    Effect.gen(function* () {
      const { append, sent } = yield* recordingShipper;
      yield* append(line("a"));
      yield* sent.pipe(
        Effect.repeat({ until: (all) => all.length > 0, schedule: Schedule.spaced("20 millis") }),
        Effect.timeout("10 seconds"),
      );
      expect(yield* sent).toEqual([["a"]]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
