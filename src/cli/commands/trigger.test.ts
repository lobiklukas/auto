import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { verifySentrySignature } from "../../core/triggers/sentrySignature.ts";
import type { Automation } from "../../domain/Automation.ts";
import { HookResponse } from "../../domain/Delivery.ts";
import { testAutomation } from "../../domain/testing.ts";
import { ExitCode } from "../failures.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "../testing.ts";
import { hookHeaders, sentryHeaders } from "./trigger.ts";

const BODY = '{"action":"created"}';

const sentryAutomation: Automation = {
  ...testAutomation(),
  trigger: {
    kind: "sentry",
    clientSecret: "SENTRY_CLIENT_SECRET",
    authToken: "SENTRY_AUTH_TOKEN",
    filters: { on: ["created"] },
  },
};

const apply = (spec: unknown) =>
  runAuto(["automations", "apply", "-f", "-"], { stdin: JSON.stringify(spec) });

describe("auto trigger", () => {
  it.effect("sentryHeaders signs the body as the Sentry trigger verifies it", () =>
    Effect.gen(function* () {
      const headers = yield* sentryHeaders(Redacted.make("client-secret"), BODY);
      assert.strictEqual(headers["sentry-hook-resource"], "issue");
      assert.match(headers["sentry-hook-timestamp"], /^\d+$/);
      assert.isTrue(
        yield* verifySentrySignature("client-secret", BODY, headers["sentry-hook-signature"]),
      );
    }),
  );

  it.effect(
    "hookHeaders: a token for an http trigger with a tokenSecret, a signature for Sentry",
    () =>
      Effect.gen(function* () {
        const secret = Redacted.make("s3cret");
        const tokened: Automation = {
          ...testAutomation(),
          trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
        };
        assert.deepStrictEqual(yield* hookHeaders(tokened, secret, BODY), {
          "x-auto-token": "s3cret",
        });
        const signed = yield* hookHeaders(sentryAutomation, secret, BODY);
        assert.isTrue(
          yield* verifySentrySignature("s3cret", BODY, signed["sentry-hook-signature"] ?? ""),
        );
        const untokened = yield* Effect.flip(hookHeaders(testAutomation(), secret, BODY));
        assert.strictEqual(untokened._tag, "InvalidInput");
      }),
  );

  it.effect("--secret-env sends an http trigger's token; without it the hook is 401", () =>
    Effect.gen(function* () {
      yield* runAuto(["secrets", "set", "HOOK_TOKEN"], { stdin: "letmein" });
      yield* apply({
        name: "guarded",
        repo: "r",
        trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
      });
      const fire = (env: Readonly<Record<string, string>>, ...flags: ReadonlyArray<string>) =>
        runAuto(["trigger", "guarded", "--event", "-", ...flags], { stdin: BODY, env });

      const accepted = yield* fire({ TOKEN: "letmein" }, "--secret-env", "TOKEN");
      assert.strictEqual(jsonOf(HookResponse, accepted).delivery.status, "accepted");
      const missing = yield* fire({});
      assert.deepStrictEqual(
        [missing.exitCode, jsonOf(ErrorOutput, missing, "stderr").code],
        [ExitCode.unauthorized, "HookRejected"],
      );
      const wrong = yield* fire({ TOKEN: "nope" }, "--secret-env", "TOKEN");
      assert.strictEqual(wrong.exitCode, ExitCode.unauthorized);
      const unset = yield* fire({}, "--secret-env", "TOKEN");
      assert.deepStrictEqual(
        [unset.exitCode, jsonOf(ErrorOutput, unset, "stderr").code],
        [ExitCode.usage, "InvalidInput"],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "a schedule automation's hook refuses the trigger, and --secret-env is a usage error",
    () =>
      Effect.gen(function* () {
        yield* apply({
          name: "nightly",
          repo: "r",
          trigger: { kind: "schedule", cron: "0 3 * * *" },
        });
        const refused = yield* runAuto(["trigger", "nightly", "--event", "-"], { stdin: BODY });
        assert.deepStrictEqual(
          [refused.exitCode, jsonOf(ErrorOutput, refused, "stderr").code],
          [ExitCode.unauthorized, "HookRejected"],
        );
        assert.match(
          jsonOf(ErrorOutput, refused, "stderr").error,
          /^this automation runs on a schedule, not a hook/,
        );
        const withSecret = yield* runAuto(
          ["trigger", "nightly", "--event", "-", "--secret-env", "TOKEN"],
          { stdin: BODY, env: { TOKEN: "x" } },
        );
        assert.deepStrictEqual(
          [withSecret.exitCode, jsonOf(ErrorOutput, withSecret, "stderr").code],
          [ExitCode.usage, "InvalidInput"],
        );
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "a token for an http trigger without a tokenSecret, or a body that is not JSON, is 2",
    () =>
      Effect.gen(function* () {
        yield* apply({ name: "hello", repo: "r" });
        const untokened = yield* runAuto(
          ["trigger", "hello", "--event", "-", "--secret-env", "TOKEN"],
          { stdin: BODY, env: { TOKEN: "x" } },
        );
        assert.deepStrictEqual(
          [untokened.exitCode, jsonOf(ErrorOutput, untokened, "stderr").code],
          [ExitCode.usage, "InvalidInput"],
        );
        const notJson = yield* runAuto(["trigger", "hello", "--event", "-"], { stdin: "{" });
        assert.deepStrictEqual(
          [notJson.exitCode, jsonOf(ErrorOutput, notJson, "stderr").code],
          [ExitCode.usage, "InvalidHookBody"],
        );
      }).pipe(Effect.provide(cliTestLayer())),
  );
});
