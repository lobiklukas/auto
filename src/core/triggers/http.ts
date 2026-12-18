/**
 * The `http` trigger: the JSON body is the event, evaluated before the
 * response. With `tokenSecret` set, the request must carry that secret's value
 * as `?token=` or the `X-Auto-Token` header.
 */
import { Effect, Redacted } from "effect";
import { HookRejected, TriggerFailed } from "../../domain/Delivery.ts";
import type { HttpTrigger } from "../../domain/Trigger.ts";
import { constantTimeEqual } from "../constantTime.ts";
import { Secrets } from "../secrets.ts";
import { Evaluation, type HookRequest, type TriggerHandler } from "./handler.ts";

export const TOKEN_HEADER = "x-auto-token";

export const makeHttpTriggerHandler = Effect.gen(function* () {
  const secrets = yield* Secrets;

  const verify = Effect.fn("HttpTrigger.verify")(function* ({
    trigger,
    request,
  }: {
    readonly trigger: HttpTrigger;
    readonly request: HookRequest;
  }) {
    const secretName = trigger.tokenSecret;
    if (secretName === undefined) return;
    const values = yield* secrets
      .reveal([secretName])
      .pipe(Effect.mapError((error) => new TriggerFailed({ message: error.message })));
    const expected = values.get(secretName);
    if (expected === undefined) {
      return yield* new TriggerFailed({ message: `token secret ${secretName} does not exist` });
    }
    const presented = request.query["token"] ?? request.headers[TOKEN_HEADER];
    if (presented === undefined) return yield* new HookRejected({ message: "token required" });
    if (!constantTimeEqual(presented, Redacted.value(expected))) {
      return yield* new HookRejected({ message: "invalid token" });
    }
    yield* secrets
      .markUsed([secretName])
      .pipe(Effect.mapError((error) => new TriggerFailed({ message: error.message })));
  });

  const handler: TriggerHandler<HttpTrigger> = {
    evaluation: "sync",
    verify,
    evaluate: ({ delivery }) =>
      Effect.succeed(Evaluation.Accept({ event: delivery.body, dedupeKey: null })),
  };
  return handler;
});
