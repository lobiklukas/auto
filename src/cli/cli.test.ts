import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { ExitCode } from "./failures.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "./testing.ts";

const deadServer = { AUTO_URL: "http://127.0.0.1:9" };

describe("auto", () => {
  it.effect("an unreachable server is 6; an unknown command is 2; help is 0", () =>
    Effect.gen(function* () {
      const unreachable = yield* runAuto(["runs", "list"], { env: deadServer });
      assert.deepStrictEqual(
        [unreachable.exitCode, jsonOf(ErrorOutput, unreachable, "stderr").code],
        [ExitCode.unreachable, "Unreachable"],
      );
      assert.strictEqual((yield* runAuto(["runs", "nope"])).exitCode, ExitCode.usage);
      assert.strictEqual((yield* runAuto(["--help"])).exitCode, ExitCode.ok);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a failure is an error line on a terminal, and JSON there with --json", () =>
    Effect.gen(function* () {
      const human = yield* runAuto(["runs", "list"], { env: deadServer, tty: true });
      assert.match(human.stderr, /^error: /);
      const json = yield* runAuto(["runs", "list", "--json"], { env: deadServer, tty: true });
      assert.strictEqual(jsonOf(ErrorOutput, json, "stderr").code, "Unreachable");
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "a usage error with JSON output is { error, code } on stderr and nothing on stdout",
    () =>
      Effect.gen(function* () {
        const unknownFlag = yield* runAuto(["runs", "list", "--event"]);
        assert.strictEqual(unknownFlag.exitCode, ExitCode.usage);
        assert.strictEqual(unknownFlag.stdout, "");
        const error = jsonOf(ErrorOutput, unknownFlag, "stderr");
        assert.strictEqual(error.code, "UsageError");
        assert.include(error.error, "--event");

        const forced = yield* runAuto(["runs", "list", "--event", "--json"], { tty: true });
        assert.deepStrictEqual(
          [forced.stdout, jsonOf(ErrorOutput, forced, "stderr").code],
          ["", "UsageError"],
        );
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a group without a subcommand is a usage error, JSON or not", () =>
    Effect.gen(function* () {
      const json = yield* runAuto(["runs"]);
      assert.deepStrictEqual(
        [json.exitCode, json.stdout, jsonOf(ErrorOutput, json, "stderr").code],
        [ExitCode.usage, "", "UsageError"],
      );
      assert.strictEqual((yield* runAuto(["runs"], { tty: true })).exitCode, ExitCode.usage);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("--json takes a value as the parser does: --json=true, --json false, --no-json", () =>
    Effect.gen(function* () {
      const inline = yield* runAuto(["runs", "list", "--json=true"], { tty: true });
      assert.strictEqual(inline.stdout, "[]\n");
      for (const args of [["--json", "false"], ["--no-json"], ["--json=no"]]) {
        const human = yield* runAuto(["runs", "list", ...args]);
        assert.strictEqual(human.stdout, "(none)\n", args.join(" "));
      }
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
