/** One handler per trigger kind; each kind's module owns its verification and evaluation. */
import { Effect, Layer } from "effect";
import { TriggerHandlers } from "./handler.ts";
import { makeHttpTriggerHandler } from "./http.ts";
import { makeSentryTriggerHandler } from "./sentry.ts";

export const TriggerHandlersLive = Layer.effect(
  TriggerHandlers,
  Effect.all({ http: makeHttpTriggerHandler, sentry: makeSentryTriggerHandler }).pipe(
    Effect.map((handlers) => TriggerHandlers.of(handlers)),
  ),
);
