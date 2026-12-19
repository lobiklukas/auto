import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto, tempDirectory } from "../testing.ts";

describe("auto dev", () => {
  it.effect("requires the repository argument", () =>
    Effect.gen(function* () {
      const missing = yield* runAuto(["dev"]);
      assert.deepStrictEqual(
        [missing.exitCode, jsonOf(ErrorOutput, missing, "stderr").code],
        [2, "UsageError"],
      );
      assert.include(jsonOf(ErrorOutput, missing, "stderr").error, "dir");
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("reads the event once before watching and rejects invalid JSON as a usage error", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-dev-event-");
      const event = path.join(repo, "bad.json");
      yield* fs.writeFileString(event, "{");
      const missing = path.join(repo, "missing");
      const ran = yield* runAuto([
        "dev",
        missing,
        "--event",
        event,
        "--state-root",
        path.join(repo, "state"),
      ]);
      assert.deepStrictEqual(
        [ran.exitCode, jsonOf(ErrorOutput, ran, "stderr").code],
        [2, "InvalidInput"],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "exits 1 with WatchFailed before running a workflow when the repository is missing",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const repo = yield* tempDirectory("auto-dev-missing-");
        const missing = path.join(repo, "missing");
        const stateRoot = path.join(repo, "state");
        const ran = yield* runAuto(["dev", missing, "--state-root", stateRoot]);
        assert.strictEqual(ran.exitCode, 1);
        assert.strictEqual(ran.stdout, "");
        const error = jsonOf(ErrorOutput, ran, "stderr");
        assert.strictEqual(error.code, "WatchFailed");
        assert.include(error.error, `"${missing}"`);
      }).pipe(Effect.provide(cliTestLayer())),
  );
});
