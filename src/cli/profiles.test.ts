import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { ExitCode } from "./failures.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "./testing.ts";

describe("profiles", () => {
  it.effect("AUTO_TOKEN authenticates; a wrong one is 4 with the server's error", () =>
    Effect.gen(function* () {
      const ok = yield* runAuto(["runs", "list"], { env: { AUTO_TOKEN: "admin" } });
      assert.strictEqual(ok.exitCode, ExitCode.ok);
      const wrong = yield* runAuto(["runs", "list"], { env: { AUTO_TOKEN: "nope" } });
      assert.deepStrictEqual(
        [wrong.exitCode, jsonOf(ErrorOutput, wrong, "stderr").code],
        [ExitCode.unauthorized, "Unauthorized"],
      );
    }).pipe(Effect.provide(cliTestLayer({ admin: "admin" }))),
  );
});
