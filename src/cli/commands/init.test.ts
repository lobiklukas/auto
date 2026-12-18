import { assert, describe, it } from "@effect/vitest";
import { Effect, Path, Schema } from "effect";
import { ExitCode } from "../failures.ts";
import { cliTestLayer, jsonOf, runAuto, tempDirectory } from "../testing.ts";

const InitOutput = Schema.Struct({
  template: Schema.String,
  dir: Schema.String,
  files: Schema.Array(
    Schema.Struct({ file: Schema.String, action: Schema.Literals(["created", "kept"]) }),
  ),
});
const ValidateOutput = Schema.Struct({ warnings: Schema.Array(Schema.String) });

describe("auto init", () => {
  it.live("scaffolds the http template once, keeping the files that exist", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-init-");
      const init = jsonOf(InitOutput, yield* runAuto(["init", repo]));
      assert.deepStrictEqual(
        init.files.map((file) => [path.basename(file.file), file.action]),
        [
          ["auto.config.ts", "created"],
          ["workflow.ts", "created"],
          ["event.json", "created"],
          ["automation.json", "created"],
        ],
      );
      const again = jsonOf(InitOutput, yield* runAuto(["init", repo]));
      assert.isTrue(again.files.every((file) => file.action === "kept"));
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live("scaffolds a sentry-fix workflow in its own folder that validates", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-init-");
      const autoDir = ".auto/sentry-fix";
      const init = jsonOf(
        InitOutput,
        yield* runAuto(["init", repo, "--auto-dir", autoDir, "--template", "sentry-fix"]),
      );
      assert.strictEqual(init.dir, path.join(repo, autoDir));
      assert.isTrue(init.files.every((file) => file.action === "created"));
      const validated = yield* runAuto(["validate", repo, "--auto-dir", autoDir]);
      assert.strictEqual(validated.exitCode, 0);
      assert.deepStrictEqual(jsonOf(ValidateOutput, validated).warnings, []);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live("an --auto-dir outside the repository is 2; one with a space and a quote runs", () =>
    Effect.gen(function* () {
      const repo = yield* tempDirectory("auto-init-");
      for (const outside of ["/abs", "../x"]) {
        const refused = yield* runAuto(["init", repo, "--auto-dir", outside]);
        assert.strictEqual(refused.exitCode, ExitCode.usage, outside);
      }
      const autoDir = ".auto/it's here";
      assert.strictEqual((yield* runAuto(["init", repo, "--auto-dir", autoDir])).exitCode, 0);
      const ran = yield* runAuto(["run", repo, "--auto-dir", autoDir]);
      assert.strictEqual(ran.exitCode, ExitCode.ok, ran.stderr);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
