import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { RunQueue } from "../../core/runQueue.ts";
import { Automation } from "../../domain/Automation.ts";
import { HookResponse } from "../../domain/Delivery.ts";
import { Notification } from "../../domain/Notification.ts";
import { ExitCode } from "../failures.ts";
import { cliTestLayer, jsonOf, runAuto } from "../testing.ts";

const WORKER = "test-worker";

const setSecret = (name: string, value: string) =>
  runAuto(["secrets", "set", name], { stdin: `${value}\n` });

const ApplyOutput = Schema.Struct({ action: Schema.String, automation: Automation });

describe("auto notifications", () => {
  it.effect("lists the notification attempts of a failed run, filtered and limited", () =>
    Effect.gen(function* () {
      yield* setSecret("SLACK_WEBHOOK", "https://hooks.slack.example/services/T/B/X");
      const applied = jsonOf(
        ApplyOutput,
        yield* runAuto(["automations", "apply", "-f", "-"], {
          stdin: JSON.stringify({
            name: "hello",
            repo: "examples/hello-auto",
            notify: { secret: "SLACK_WEBHOOK", on: ["failed"] },
          }),
        }),
      );
      const { run } = jsonOf(
        HookResponse,
        yield* runAuto(["trigger", "hello", "--event", "-"], { stdin: '{"name":"auto"}' }),
      );
      if (run === null) return assert.fail("no run");
      const queue = yield* RunQueue;
      const [claimed] = yield* queue.claim({ workerId: WORKER, slots: 1 });
      if (claimed === undefined) return assert.fail("nothing to claim");
      yield* queue.finish(claimed.run.id, {
        workerId: WORKER,
        attempt: claimed.run.attempt,
        status: "failed",
        exitCode: 1,
        error: "boom",
        result: { ok: false },
      });

      const listed = jsonOf(
        Schema.Array(Notification),
        yield* runAuto(["notifications", "list", "--automation", "hello", "--run", run.id]),
      );
      assert.strictEqual(listed.length, 1);
      assert.deepStrictEqual(
        [
          listed[0]?.automationId,
          listed[0]?.runId,
          listed[0]?.secret,
          listed[0]?.status,
          listed[0]?.reason,
        ],
        [
          applied.automation.id,
          run.id,
          "SLACK_WEBHOOK",
          "failed",
          "no notification sender in this environment",
        ],
      );
      const limited = jsonOf(
        Schema.Array(Notification),
        yield* runAuto(["notifications", "list", "--limit", "1"]),
      );
      assert.deepStrictEqual(
        limited.map((each) => each.id),
        [listed[0]?.id],
      );
      const human = yield* runAuto(["notifications", "list"], { tty: true });
      assert.match(human.stdout, /ID\s+STATUS\s+AUTOMATION\s+RUN\s+SECRET\s+ATTEMPTED\s+REASON/);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a malformed --run or out-of-range --limit is a usage error", () =>
    Effect.gen(function* () {
      const badRun = yield* runAuto(["notifications", "list", "--run", "nope"]);
      assert.strictEqual(badRun.exitCode, ExitCode.usage);
      const badLimit = yield* runAuto(["notifications", "list", "--limit", "0"]);
      assert.strictEqual(badLimit.exitCode, ExitCode.usage);
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
