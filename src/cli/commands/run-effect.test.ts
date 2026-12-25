import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { cliTestLayer, jsonOf, runAuto, tempDirectory } from "../testing.ts";

const OTelEnvKeys = [
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_TRACES_EXPORTER",
  "OTEL_METRICS_EXPORTER",
  "OTEL_LOGS_EXPORTER",
  "OTEL_SERVICE_NAME",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_SDK_DISABLED",
] as const;

const EffectResult = Schema.Struct({
  greeting: Schema.String,
  runId: Schema.String,
  attempt: Schema.Number,
});

const RunOutput = Schema.Struct({
  runId: Schema.String,
  status: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  result: Schema.NullOr(EffectResult),
  stateDir: Schema.String,
});

describe("auto run examples/agent-auto", () => {
  for (const autoDir of [".auto", ".auto-node"]) {
    it.live(`runs the scripted agent of ${autoDir} without a server and prints its trace`, () =>
      Effect.gen(function* () {
        const stateRoot = yield* tempDirectory("auto-run-agent-");
        const ran = yield* runAuto(
          ["run", "examples/agent-auto", "--auto-dir", autoDir, "--state-root", stateRoot],
          { tty: true, env: { AUTO_URL: "", XDG_CONFIG_HOME: stateRoot } },
        );
        assert.strictEqual(ran.exitCode, 0, ran.stderr);
        assert.match(ran.stdout, /\d+ spans · \d model calls · \d tool calls · [\d,]+ tokens in/);
        // The agent inside the step, a tool that worked and the one that did not.
        assert.match(ran.stdout, /auto\.step\.answer .*\n +invoke_agent docs-agent /);
        assert.match(ran.stdout, /execute_tool list_docs/);
        assert.match(ran.stdout, /execute_tool read_doc .*ERROR ENOENT/);
      }).pipe(Effect.provide(cliTestLayer())),
    );
  }
});

describe("auto run examples/effect-auto", () => {
  it.live("runs the Effect workflow locally, with no OTLP env set, and reports its result", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = path.resolve(path.join("examples", "effect-auto"));
      const stateRoot = yield* tempDirectory("auto-run-effect-");
      const saved = new Map<string, string | undefined>();
      for (const key of OTelEnvKeys) {
        saved.set(key, process.env[key]);
        delete process.env[key];
      }
      try {
        const ran = yield* runAuto([
          "run",
          repo,
          ...["--env", "GREETING=hola"],
          ...["--state-root", stateRoot],
        ]);

        assert.strictEqual(ran.exitCode, 0, ran.stderr);
        const outcome = jsonOf(RunOutput, ran);
        assert.strictEqual(outcome.status, "succeeded");
        assert.strictEqual(outcome.result?.greeting, "hola, world!");
        assert.strictEqual(outcome.result?.attempt, 1);
        assert.include(ran.stderr, "hola, world!");
        assert.isTrue(yield* fs.exists(path.join(outcome.stateDir, "steps", "greet.json")));
      } finally {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
