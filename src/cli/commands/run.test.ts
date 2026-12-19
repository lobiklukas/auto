import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto, tempDirectory } from "../testing.ts";

const RunOutput = Schema.Struct({
  runId: Schema.String,
  status: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Unknown),
  stateDir: Schema.String,
});

describe("auto run", () => {
  it.live("runs a scaffolded workflow locally, its output on stderr with JSON", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-run-");
      yield* runAuto(["init", repo]);
      const ran = yield* runAuto([
        "run",
        repo,
        ...["--event", path.join(repo, ".auto", "event.json")],
        ...["--state-root", path.join(repo, "state")],
      ]);
      const outcome = jsonOf(RunOutput, ran);
      assert.deepStrictEqual([ran.exitCode, outcome.status, outcome.exitCode], [0, "succeeded", 0]);
      assert.isNull(outcome.result);
      assert.include(ran.stderr, 'event: {"name":"auto"}');
      assert.include(ran.stderr, "auto: run: bun run .auto/workflow.ts");
      assert.isTrue(yield* fs.exists(outcome.stateDir));
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live("passes env and masked secrets, and exits 1 when the workflow fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-run-");
      yield* fs.makeDirectory(path.join(repo, ".auto"));
      yield* fs.writeFileString(
        path.join(repo, ".auto", "auto.config.mjs"),
        `export default ${JSON.stringify({
          runtime: "process",
          run: 'echo "$GREETING $API_KEY $AUTO_EVENT"; exit 3',
        })};\n`,
      );
      const ran = yield* runAuto(
        [
          "run",
          repo,
          ...["--env", "GREETING=hola", "--secret", "API_KEY", "--event", "-"],
          ...["--state-root", path.join(repo, "state")],
        ],
        { stdin: '{"n":1}', env: { API_KEY: "s3cr3t" } },
      );
      assert.strictEqual(ran.exitCode, 1);
      assert.include(ran.stderr, 'hola *** {"n":1}');
      assert.notInclude(ran.stderr + ran.stdout, "s3cr3t");
      const outcome = jsonOf(RunOutput, ran);
      assert.deepStrictEqual([outcome.exitCode, outcome.error], [3, "workflow exited with code 3"]);

      const missing = yield* runAuto(["run", repo, "--secret", "NOT_SET"]);
      assert.strictEqual(missing.exitCode, 2);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live(
    "reports the workflow's result.json with secrets masked, and never prints the secret",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* tempDirectory("auto-run-result-");
        yield* fs.makeDirectory(path.join(repo, ".auto"));
        yield* fs.writeFileString(
          path.join(repo, ".auto", "auto.config.mjs"),
          `export default ${JSON.stringify({
            runtime: "process",
            run: 'printf \'{"ok":true,"token":"%s","items":[1,"two"]}\' "$API_KEY" > "$AUTO_STATE_DIR/result.json"',
          })};\n`,
        );
        const ran = yield* runAuto(
          ["run", repo, ...["--secret", "API_KEY"], ...["--state-root", path.join(repo, "state")]],
          { env: { API_KEY: "s3cr3t-result-value" } },
        );
        assert.strictEqual(ran.exitCode, 0);
        assert.notInclude(ran.stdout + ran.stderr, "s3cr3t-result-value");
        const outcome = jsonOf(RunOutput, ran);
        assert.deepStrictEqual(outcome.result, { ok: true, token: "***", items: [1, "two"] });

        const human = yield* runAuto(
          ["run", repo, ...["--secret", "API_KEY"], ...["--state-root", path.join(repo, "state")]],
          { env: { API_KEY: "s3cr3t-result-value" }, tty: true },
        );
        assert.strictEqual(human.exitCode, 0);
        assert.match(
          human.stdout,
          /^result:\s+\{"ok":true,"token":"\*\*\*","items":\[1,"two"\]\}$/m,
        );
        assert.notInclude(human.stdout + human.stderr, "s3cr3t-result-value");
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.live("runs without a server, but not with a config file it cannot read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* tempDirectory("auto-run-");
      const home = yield* tempDirectory("auto-home-");
      yield* runAuto(["init", repo]);
      const args = ["run", repo, "--state-root", path.join(repo, "state")];

      const serverless = yield* runAuto(args, { env: { HOME: home, AUTO_URL: "" } });
      assert.strictEqual(serverless.exitCode, 0);

      yield* fs.makeDirectory(path.join(home, ".config", "auto"), { recursive: true });
      yield* fs.writeFileString(path.join(home, ".config", "auto", "config.json"), "{");
      const broken = yield* runAuto(args, { env: { HOME: home, AUTO_URL: "" } });
      assert.deepStrictEqual(
        [broken.exitCode, jsonOf(ErrorOutput, broken, "stderr").code],
        [2, "InvalidInput"],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
