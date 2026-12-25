import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Path, Schema } from "effect";
import { AutoConfig } from "@auto/sdk";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto, tempDirectory } from "../testing.ts";

const ValidateOutput = Schema.Struct({
  config: AutoConfig,
  warnings: Schema.Array(Schema.String),
});

describe("auto validate", () => {
  it.live("prints the decoded config of a scaffolded workflow, with the default timeout", () =>
    Effect.gen(function* () {
      const repo = yield* tempDirectory("auto-validate-");
      yield* runAuto(["init", repo]);
      const validated = jsonOf(ValidateOutput, yield* runAuto(["validate", repo]));
      const { timeout, ...config } = validated.config;
      assert.deepStrictEqual(
        [config, Duration.toMillis(timeout), validated.warnings],
        [{ runtime: "process", run: "bun run .auto/workflow.ts" }, 60_000, []],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live("reports a broken config (1) and warns about an unsupported runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-validate-");
      const configFile = path.join(repo, ".auto", "auto.config.mjs");
      yield* fs.makeDirectory(path.join(repo, ".auto"));

      yield* fs.writeFileString(configFile, 'export default { runtime: "process" };\n');
      const invalid = yield* runAuto(["validate", repo]);
      assert.deepStrictEqual(
        [invalid.exitCode, jsonOf(ErrorOutput, invalid, "stderr").code],
        [1, "AutoConfigError"],
      );

      yield* fs.writeFileString(
        configFile,
        'export default { runtime: "container", image: "node:24", run: "true" };\n',
      );
      const container = jsonOf(ValidateOutput, yield* runAuto(["validate", repo]));
      assert.deepStrictEqual(container.warnings, []);

      yield* fs.writeFileString(
        configFile,
        'export default { runtime: "sandbox", image: "node:24", run: "true" };\n',
      );
      const sandbox = jsonOf(ValidateOutput, yield* runAuto(["validate", repo]));
      assert.match(sandbox.warnings[0] ?? "", /runtime "sandbox" is not enabled on this worker/);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
