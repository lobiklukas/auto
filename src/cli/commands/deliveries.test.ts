import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Delivery, HookResponse } from "../../domain/Delivery.ts";
import { ExitCode } from "../failures.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "../testing.ts";

describe("auto deliveries", () => {
  it.effect("list, get and replay show what came in", () =>
    Effect.gen(function* () {
      yield* runAuto(["automations", "apply", "-f", "-"], {
        stdin: JSON.stringify({ name: "hello", repo: "examples/hello-auto" }),
      });
      const { delivery } = jsonOf(
        HookResponse,
        yield* runAuto(["trigger", "hello", "--event", "-"], { stdin: '{"name":"auto"}' }),
      );
      const listed = jsonOf(
        Schema.Array(Delivery),
        yield* runAuto(["deliveries", "list", "--automation", "hello", "--status", "accepted"]),
      );
      assert.deepStrictEqual(
        listed.map((each) => each.id),
        [delivery.id],
      );
      const got = jsonOf(Delivery, yield* runAuto(["deliveries", "get", delivery.id]));
      assert.deepStrictEqual(got.body, { name: "auto" });
      const replayed = jsonOf(Delivery, yield* runAuto(["deliveries", "replay", delivery.id]));
      assert.notStrictEqual(replayed.id, delivery.id);
      assert.strictEqual(replayed.status, "accepted");
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("an unknown delivery is 3, a malformed id is 2", () =>
    Effect.gen(function* () {
      const unknown = yield* runAuto(["deliveries", "get", "dlv_00000000000000000000000000"]);
      assert.deepStrictEqual(
        [unknown.exitCode, jsonOf(ErrorOutput, unknown, "stderr").code],
        [ExitCode.notFound, "DeliveryNotFound"],
      );
      assert.strictEqual((yield* runAuto(["deliveries", "get", "nope"])).exitCode, ExitCode.usage);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
