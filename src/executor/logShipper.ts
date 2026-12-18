/**
 * Buffers a run's output, masks secret values, and ships it to the server in
 * batches (every `interval` and when its scope closes). Flushes never
 * overlap, so the server numbers the chunks in output order.
 */
import { type Duration, Effect, Ref, Result, Schedule, type Scope, Semaphore } from "effect";
import { type LogChunkInput, MAX_LOG_CHUNKS_PER_REQUEST } from "../domain/Executor.ts";

export const MASK = "***";

/** Replaces every secret value (and every line of a multi-line one) with `***`. */
export const maskSecrets = (text: string, secrets: ReadonlyArray<string>): string => {
  const needles = secrets
    .flatMap((secret) => [secret, ...secret.split(/\r?\n/)])
    .filter((needle) => needle.length > 0)
    .sort((a, b) => b.length - a.length);
  return needles.reduce((masked, needle) => masked.split(needle).join(MASK), text);
};

/** Adjacent output of one stream is merged into one chunk up to this size. */
export const MAX_CHUNK_CHARS = 16_384;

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

    const push = (chunk: LogChunkInput) =>
      Ref.update(buffer, (chunks) => {
        const text = maskSecrets(chunk.text, options.secrets);
        const last = chunks.at(-1);
        return last !== undefined &&
          last.stream === chunk.stream &&
          last.text.length + text.length <= MAX_CHUNK_CHARS
          ? [...chunks.slice(0, -1), { stream: last.stream, text: last.text + text }]
          : [...chunks, { stream: chunk.stream, text }];
      });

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
