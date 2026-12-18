/**
 * Buffers a run's output, masks secret values, and ships it to the server in
 * batches (every `interval` and when its scope closes). Flushes never
 * overlap, so the server numbers the chunks in output order.
 */
import { type Duration, Effect, Ref, Result, Schedule, type Scope, Semaphore } from "effect";
import {
  type LogChunkInput,
  MAX_LOG_CHUNK_CHARS,
  MAX_LOG_CHUNKS_PER_REQUEST,
} from "../domain/Executor.ts";

export const MASK = "***";

/** Replaces every secret value (and every line of a multi-line one) with `***`. */
export const maskSecrets = (text: string, secrets: ReadonlyArray<string>): string => {
  const needles = secrets
    .flatMap((secret) => [secret, ...secret.split(/\r?\n/)])
    .filter((needle) => needle.length > 0)
    .sort((a, b) => b.length - a.length);
  return needles.reduce((masked, needle) => masked.split(needle).join(MASK), text);
};

/**
 * `text` in pieces of at most `max` UTF-16 code units (the last one shorter),
 * never between the two halves of a surrogate pair.
 */
export const splitText = (text: string, max: number): ReadonlyArray<string> => {
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > max) {
    const last = text.charCodeAt(start + max - 1);
    const end = last >= 0xd800 && last <= 0xdbff ? start + max - 1 : start + max;
    pieces.push(text.slice(start, end));
    start = end;
  }
  pieces.push(text.slice(start));
  return pieces;
};

/** The last flush, when the run's scope closes, gives up after this long so a stalled server cannot hold the slot. */
export const FINAL_FLUSH_TIMEOUT = "30 seconds";

export type LogShipper = {
  readonly push: (chunk: LogChunkInput) => Effect.Effect<void>;
  readonly flush: Effect.Effect<void>;
};

export const makeLogShipper = (options: {
  readonly send: (chunks: ReadonlyArray<LogChunkInput>) => Effect.Effect<unknown, unknown>;
  readonly secrets: ReadonlyArray<string>;
  readonly interval: Duration.Input;
}): Effect.Effect<LogShipper, never, Scope.Scope> =>
  Effect.gen(function* () {
    const buffer = yield* Ref.make<ReadonlyArray<LogChunkInput>>([]);
    const lock = yield* Semaphore.make(1);

    /** Adjacent output of one stream is merged into one chunk while it fits the chunk size. */
    const append = (
      chunks: ReadonlyArray<LogChunkInput>,
      next: LogChunkInput,
    ): ReadonlyArray<LogChunkInput> => {
      const last = chunks.at(-1);
      return last !== undefined &&
        last.stream === next.stream &&
        last.text.length + next.text.length <= MAX_LOG_CHUNK_CHARS
        ? [...chunks.slice(0, -1), { stream: last.stream, text: last.text + next.text }]
        : [...chunks, next];
    };

    // Masked first, so a secret is never split across chunks unmasked.
    const push = (chunk: LogChunkInput) =>
      Ref.update(buffer, (chunks) =>
        splitText(maskSecrets(chunk.text, options.secrets), MAX_LOG_CHUNK_CHARS).reduce(
          (all, text) => append(all, { stream: chunk.stream, text }),
          chunks,
        ),
      );

    /** Sends what is buffered; a failed batch goes back to the front of the buffer. */
    const flush = lock.withPermits(1)(
      Effect.gen(function* () {
        const pending = yield* Ref.getAndSet(buffer, []);
        for (let start = 0; start < pending.length; start += MAX_LOG_CHUNKS_PER_REQUEST) {
          const batch = pending.slice(start, start + MAX_LOG_CHUNKS_PER_REQUEST);
          const sent = yield* Effect.result(options.send(batch));
          if (Result.isFailure(sent)) {
            yield* Ref.update(buffer, (later) => [...pending.slice(start), ...later]);
            yield* Effect.logWarning("could not ship run logs; will retry", sent.failure);
            return;
          }
        }
      }),
    );

    yield* flush.pipe(Effect.repeat(Schedule.spaced(options.interval)), Effect.forkScoped);
    yield* Effect.addFinalizer(() =>
      flush.pipe(
        Effect.timeoutOrElse({
          duration: FINAL_FLUSH_TIMEOUT,
          orElse: () => Effect.logWarning("gave up shipping the last run logs"),
        }),
      ),
    );
    return { push, flush };
  });
