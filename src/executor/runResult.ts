/**
 * The workflow's structured result: any JSON value it wrote to
 * `$AUTO_STATE_DIR/result.json` (at most `MAX_RUN_RESULT_BYTES`). Secret values
 * are masked before the result leaves the worker. A missing file is no result
 * and no notice; an unreadable, non-regular, oversized or invalid one is
 * ignored with a notice for a `system` log line.
 */
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { MAX_RUN_RESULT_BYTES } from "../domain/Run.ts";
import { maskSecrets } from "./logShipper.ts";

/** The file the workflow writes its result to, inside `AUTO_STATE_DIR`. */
export const RESULT_FILE = "result.json";

/** A state-dir read is local and tiny; a FIFO or a stalled mount must not hold a worker slot. */
const READ_TIMEOUT = "5 seconds";

export type RunResultRead = {
  readonly result: unknown;
  readonly notice: string | null;
};

const ResultJson = Schema.fromJsonString(Schema.Unknown);

/** Every string in `value`, object keys included, with secret values replaced by `***`. */
const maskValue = (value: unknown, secrets: ReadonlyArray<string>): unknown => {
  if (typeof value === "string") return maskSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => maskValue(item, secrets));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        maskSecrets(key, secrets),
        maskValue(item, secrets),
      ]),
    );
  }
  return value;
};

const ignored = (error: { readonly message: string }): RunResultRead => ({
  result: null,
  notice: `ignored ${RESULT_FILE}: ${error.message}`,
});

const reject = (message: string) => Effect.fail(new Error(message));

export const readRunResult = Effect.fn("executor.readRunResult")(function* (
  stateDir: string,
  secrets: ReadonlyArray<string>,
): Effect.fn.Return<RunResultRead, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, RESULT_FILE);

  const read = Effect.gen(function* () {
    const info = yield* fs
      .lstat(file)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
    if (info === undefined) return { result: null, notice: null } satisfies RunResultRead;
    // The state dir is mounted read-write into run containers: never open a
    // symlink, FIFO, device or directory the workflow put at result.json.
    if (info.type !== "File") return yield* reject(`not a regular file (${info.type})`);
    const handle = yield* fs.open(file, { flag: "r", noFollow: true });
    const opened = yield* handle.stat;
    if (opened.type !== "File") return yield* reject(`not a regular file (${opened.type})`);
    // Read at most MAX_RUN_RESULT_BYTES + 1 bytes through the opened handle, so
    // a file that grows after the type check cannot exceed the cap or make the read unbounded.
    const buffer = new Uint8Array(MAX_RUN_RESULT_BYTES + 1);
    let total = 0;
    while (total < buffer.byteLength) {
      const read = yield* handle.read(buffer.subarray(total));
      if (read === 0) break;
      total += read;
    }
    if (total > MAX_RUN_RESULT_BYTES) {
      return yield* reject(`over the ${MAX_RUN_RESULT_BYTES} byte limit`);
    }
    return yield* Schema.decodeUnknownEffect(ResultJson)(
      new TextDecoder().decode(buffer.subarray(0, total)),
    ).pipe(
      Effect.match({
        onFailure: (issue) => ({
          result: null,
          notice: `ignored ${RESULT_FILE}: invalid JSON: ${issue.message}`,
        }),
        onSuccess: (value) => ({ result: maskValue(value, secrets), notice: null }),
      }),
    );
  });

  const outcome = yield* read.pipe(
    Effect.scoped,
    Effect.catch((error) => Effect.succeed(ignored(error))),
    Effect.timeoutOption(READ_TIMEOUT),
  );
  return Option.getOrElse(outcome, () => ({
    result: null,
    notice: `ignored ${RESULT_FILE}: read timed out after ${READ_TIMEOUT}`,
  }));
});
