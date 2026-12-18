import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Redacted, Schema } from "effect";
import { Secrets } from "../../core/secrets.ts";
import { Secret } from "../../domain/Secret.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "../testing.ts";

const SetOutput = Schema.Struct({
  action: Schema.Literals(["created", "updated"]),
  secret: Secret,
});

describe("auto secrets", () => {
  it.effect("set reads the value from stdin, creates then rotates, and never prints it", () =>
    Effect.gen(function* () {
      const created = yield* runAuto(["secrets", "set", "GH_TOKEN", "--description", "gh"], {
        stdin: "ghp_first\n",
      });
      assert.strictEqual(jsonOf(SetOutput, created).action, "created");
      const rotated = yield* runAuto(["secrets", "set", "GH_TOKEN"], { stdin: "ghp_second" });
      assert.strictEqual(jsonOf(SetOutput, rotated).action, "updated");
      for (const result of [created, rotated]) {
        assert.notInclude(result.stdout + result.stderr, "ghp_");
      }

      const secrets = yield* Secrets;
      const revealed = yield* secrets.reveal(["GH_TOKEN"]);
      assert.deepStrictEqual(
        Option.map(Option.fromNullishOr(revealed.get("GH_TOKEN")), Redacted.value),
        Option.some("ghp_second"),
      );
      const listed = jsonOf(Schema.Array(Secret), yield* runAuto(["secrets", "list"]));
      assert.deepStrictEqual(
        listed.map((secret) => [secret.name, secret.description]),
        [["GH_TOKEN", "gh"]],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("set refuses an empty value and an invalid name", () =>
    Effect.gen(function* () {
      const empty = yield* runAuto(["secrets", "set", "GH_TOKEN"], { stdin: "\n" });
      assert.strictEqual(empty.exitCode, 2);
      assert.strictEqual(jsonOf(ErrorOutput, empty, "stderr").code, "InvalidInput");
      const badName = yield* runAuto(["secrets", "set", "gh-token"], { stdin: "x" });
      assert.strictEqual(badName.exitCode, 2);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("delete removes a secret, refuses one in use (1) and a missing one (3)", () =>
    Effect.gen(function* () {
      yield* runAuto(["secrets", "set", "USED"], { stdin: "u" });
      yield* runAuto(["secrets", "set", "SPARE"], { stdin: "s" });
      yield* runAuto(["automations", "apply", "-f", "-"], {
        stdin: JSON.stringify({ name: "hello", repo: "r", secrets: ["USED"] }),
      });

      const inUse = yield* runAuto(["secrets", "delete", "USED"]);
      assert.strictEqual(inUse.exitCode, 1);
      assert.strictEqual(jsonOf(ErrorOutput, inUse, "stderr").code, "SecretInUse");
      assert.strictEqual((yield* runAuto(["secrets", "delete", "SPARE"])).exitCode, 0);
      assert.strictEqual((yield* runAuto(["secrets", "delete", "SPARE"])).exitCode, 3);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
