import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { MAX_RUN_RESULT_BYTES } from "../domain/Run.ts";
import { readRunResult, RESULT_FILE } from "./runResult.ts";

const stateDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-result-" });
  return {
    dir,
    file: path.join(dir, RESULT_FILE),
    read: (secrets: ReadonlyArray<string> = []) => readRunResult(dir, secrets),
  };
});

describe("readRunResult", () => {
  it.effect(`returns null and no notice when ${RESULT_FILE} is missing`, () =>
    Effect.gen(function* () {
      const { read } = yield* stateDir;
      expect(yield* read()).toEqual({ result: null, notice: null });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads an object, an array, a primitive or null JSON value", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      const write = (value: unknown) => fs.writeFileString(file, JSON.stringify(value));

      yield* write({ ok: true, nested: [1, "two", null] });
      expect(yield* read()).toEqual({
        result: { ok: true, nested: [1, "two", null] },
        notice: null,
      });
      yield* write([true, 2, "three"]);
      expect(yield* read()).toEqual({ result: [true, 2, "three"], notice: null });
      yield* write("done");
      expect(yield* read()).toEqual({ result: "done", notice: null });
      yield* write(42);
      expect(yield* read()).toEqual({ result: 42, notice: null });
      yield* write(null);
      expect(yield* read()).toEqual({ result: null, notice: null });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores invalid JSON with a notice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      yield* fs.writeFileString(file, "{not json");
      const readResult = yield* read();
      expect(readResult.result).toBeNull();
      expect(readResult.notice ?? "").toContain(`ignored ${RESULT_FILE}: invalid JSON: `);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores a file over the byte cap with a notice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      yield* fs.writeFileString(file, JSON.stringify("x".repeat(MAX_RUN_RESULT_BYTES)));
      const readResult = yield* read();
      expect(readResult.result).toBeNull();
      expect(readResult.notice).toBe(
        `ignored ${RESULT_FILE}: over the ${MAX_RUN_RESULT_BYTES} byte limit`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(`ignores a directory at ${RESULT_FILE} with a notice`, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      yield* fs.makeDirectory(file);
      expect(yield* read()).toEqual({
        result: null,
        notice: `ignored ${RESULT_FILE}: not a regular file (Directory)`,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores a symlink without reading its target", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { file, read } = yield* stateDir;
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "auto-result-outside-" });
      const target = path.join(outside, "host.json");
      yield* fs.writeFileString(target, JSON.stringify({ leaked: "host-secret" }));
      yield* fs.symlink(target, file);
      const linked = yield* read();
      expect(linked).toEqual({
        result: null,
        notice: `ignored ${RESULT_FILE}: not a regular file (SymbolicLink)`,
      });
      expect(JSON.stringify(linked)).not.toContain("host-secret");

      // A device target would read forever if followed; lstat rejects the link first.
      yield* fs.remove(file);
      yield* fs.symlink("/dev/zero", file);
      expect(yield* read()).toEqual({
        result: null,
        notice: `ignored ${RESULT_FILE}: not a regular file (SymbolicLink)`,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(`ignores a FIFO at ${RESULT_FILE} without opening it`, () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const exitCode = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make("mkfifo", [file]));
          return yield* handle.exitCode;
        }),
      );
      expect(exitCode).toBe(0);
      expect((yield* fs.lstat(file)).type).toBe("FIFO");
      expect(yield* read()).toEqual({
        result: null,
        notice: `ignored ${RESULT_FILE}: not a regular file (FIFO)`,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("masks secret values in nested result strings and keys", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { file, read } = yield* stateDir;
      yield* fs.writeFileString(
        file,
        JSON.stringify({
          token: "s3cret",
          count: 2,
          nested: { list: ["a s3cret b", { "s3cret key": "s3cret" }], flag: false },
        }),
      );
      expect(yield* read(["s3cret"])).toEqual({
        result: {
          token: "***",
          count: 2,
          nested: { list: ["a *** b", { "*** key": "***" }], flag: false },
        },
        notice: null,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
