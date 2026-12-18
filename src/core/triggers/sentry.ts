/**
 * The `sentry` trigger's slot. Signature verification and the asynchronous
 * evaluation against the trigger's filters are not implemented yet, so every
 * request is rejected (nothing unverified is stored) and a replay fails.
 */
import { Effect } from "effect";
import { HookRejected, TriggerFailed } from "../../domain/Delivery.ts";
import type { SentryTrigger } from "../../domain/Trigger.ts";
import type { TriggerHandler } from "./handler.ts";

const NOT_AVAILABLE = "sentry triggers are not supported by this server yet";

export const makeSentryTriggerHandler = Effect.sync((): TriggerHandler<SentryTrigger> => ({
  evaluation: "async",
  verify: () => Effect.fail(new HookRejected({ message: NOT_AVAILABLE })),
  evaluate: () => Effect.fail(new TriggerFailed({ message: NOT_AVAILABLE })),
}));
