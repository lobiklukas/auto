/**
 * Follows the trace file the workflow appends to (`AUTO_TRACE_FILE`) and ships
 * its spans to the server, masked, every `interval` and on `flush`. The place in
 * the file moves only past spans the server took, so a failed batch is read
 * and sent again; the server keeps a span it already has. Problems with the
 * file end or thin the trace with a notice; they never fail the run.
 */
import {
  type Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Result,
  Schedule,
  Semaphore,
} from "effect";
import { MAX_SPANS_PER_REQUEST } from "../domain/Executor.ts";
import type { Span } from "../domain/Span.ts";
import { FINAL_FLUSH_TIMEOUT } from "./logShipper.ts";
import { spansOfLine, traceNeedles } from "./otlp.ts";

/** The longest line the worker reads; a longer one ends the attempt's trace. */
export const MAX_TRACE_LINE_BYTES = 4 * 1024 * 1024;

/** The most spans one attempt ships. */
export const MAX_SPANS_PER_ATTEMPT = 5_000;

const NEWLINE = 0x0a;

export type TraceShipper = { readonly flush: Effect.Effect<void> };

type TraceProgress = {
  /** Bytes of whole lines read and shipped. */
  readonly offset: number;
  readonly shipped: number;
  /** Nothing more is read: the file or its size is not acceptable. */
  readonly ended: boolean;
  readonly skippedLine: boolean;
};

/** Up to `MAX_TRACE_LINE_BYTES` of the file from `offset`; none when there is no file yet. */
const readFrom = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  file: string,
  offset: number,
) {
  const info = yield* fs
    .lstat(file)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
  if (info === undefined) return Option.some(new Uint8Array(0));
  // The state dir is writable by the workflow's container: never open a
  // symlink, FIFO, device or directory it put there.
  if (info.type !== "File") return Option.none();
  if (Number(info.size) <= offset) return Option.some(new Uint8Array(0));
  const handle = yield* fs.open(file, { flag: "r", noFollow: true });
  if ((yield* handle.stat).type !== "File") return Option.none();
  yield* handle.seek(BigInt(offset), "start");
  const buffer = new Uint8Array(Math.min(Number(info.size) - offset, MAX_TRACE_LINE_BYTES));
  let total = 0;
  while (total < buffer.byteLength) {
    const read = Number(yield* handle.read(buffer.subarray(total)));
    if (read === 0) break;
    total += read;
  }
  return Option.some(buffer.subarray(0, total));
}, Effect.scoped);

export const makeTraceShipper = Effect.fn("executor.makeTraceShipper")(function* (options: {
  readonly file: string;
  readonly send: (spans: ReadonlyArray<Span>) => Effect.Effect<unknown, unknown>;
  readonly secrets: ReadonlyArray<string>;
  readonly interval: Duration.Input;
  /** Tells the run's log why spans are missing. */
  readonly notice: (text: string) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const secrets = traceNeedles(options.secrets);
  const lock = yield* Semaphore.make(1);
  const progress = yield* Ref.make<TraceProgress>({
    offset: 0,
    shipped: 0,
    ended: false,
    skippedLine: false,
  });

  const end = Effect.fnUntraced(function* (reason: string) {
    yield* Ref.update(progress, (current) => ({ ...current, ended: true }));
    yield* options.notice(`trace incomplete: ${reason}`);
  });

  /** Ships the next whole lines; false when there are none, or the trace has ended. */
  const step = Effect.gen(function* () {
    const { offset, shipped, ended, skippedLine } = yield* Ref.get(progress);
    if (ended) return false;
    const read = yield* readFrom(fs, options.file, offset);
    if (Option.isNone(read)) {
      yield* end("the trace file is not a regular file");
      return false;
    }
    const bytes = read.value;
    const length = bytes.lastIndexOf(NEWLINE) + 1;
    if (length === 0) {
      if (bytes.byteLength === MAX_TRACE_LINE_BYTES) {
        yield* end(`a line is over ${MAX_TRACE_LINE_BYTES} bytes`);
      }
      return false;
    }

    let badLine = false;
    const spans = new TextDecoder()
      .decode(bytes.subarray(0, length))
      .split("\n")
      .filter((line) => line.trim() !== "")
      .flatMap((line) => {
        const decoded = spansOfLine(line, secrets);
        if (decoded === undefined) badLine = true;
        return decoded ?? [];
      });
    const accepted = spans.slice(0, MAX_SPANS_PER_ATTEMPT - shipped);
    for (let start = 0; start < accepted.length; start += MAX_SPANS_PER_REQUEST) {
      yield* options.send(accepted.slice(start, start + MAX_SPANS_PER_REQUEST));
    }

    yield* Ref.set(progress, {
      offset: offset + length,
      shipped: shipped + accepted.length,
      ended,
      skippedLine: skippedLine || badLine,
    });
    if (badLine && !skippedLine) {
      yield* options.notice("trace incomplete: skipped lines that are not OTLP/JSON traces");
    }
    if (accepted.length < spans.length) {
      yield* end(`over ${MAX_SPANS_PER_ATTEMPT} spans`);
      return false;
    }
    return true;
  });

  const flush = lock.withPermits(1)(
    Effect.gen(function* () {
      const shipped = yield* step.pipe(Effect.repeat({ while: (more) => more }), Effect.result);
      if (Result.isFailure(shipped)) {
        yield* Effect.logWarning("could not ship run spans; will retry", shipped.failure);
      }
    }),
  );

  yield* flush.pipe(Effect.repeat(Schedule.spaced(options.interval)), Effect.forkScoped);
  const shipper: TraceShipper = {
    flush: flush.pipe(
      Effect.timeoutOrElse({
        duration: FINAL_FLUSH_TIMEOUT,
        orElse: () => Effect.logWarning("gave up shipping the last run spans"),
      }),
    ),
  };
  return shipper;
});
