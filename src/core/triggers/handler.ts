/**
 * The seam between a hook request and a run, one handler per trigger kind.
 * `verify` authenticates the raw request before anything is stored; `evaluate`
 * turns a stored delivery into an event to queue (or a reason to ignore it),
 * before the response (`sync`) or after it through `Background` (`async`).
 */
import { Context, Data, type Effect } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type {
  Delivery,
  DeliverySource,
  HookRejected,
  TriggerFailed,
} from "../../domain/Delivery.ts";
import type { ScheduleTrigger } from "../../domain/Schedule.ts";
import type { HttpTrigger, SentryTrigger } from "../../domain/Trigger.ts";

export type HookRequest = {
  /** Lower-cased names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly rawBody: string;
};

/** What a trigger makes of a delivery: queue a run with this event, or ignore it for a reason. */
export type Evaluation = Data.TaggedEnum<{
  Accept: { readonly event: unknown; readonly dedupeKey: string | null };
  Ignore: { readonly reason: string };
}>;
export const Evaluation = Data.taggedEnum<Evaluation>();

export type TriggerHandler<T> = {
  readonly evaluation: "sync" | "async";
  readonly verify: (input: {
    readonly automation: Automation;
    readonly trigger: T;
    readonly request: HookRequest;
  }) => Effect.Effect<void, HookRejected | TriggerFailed>;
  readonly evaluate: (input: {
    readonly automation: Automation;
    readonly trigger: T;
    readonly delivery: Delivery;
  }) => Effect.Effect<Evaluation, TriggerFailed>;
};

export type TriggerHandlersShape = {
  readonly http: TriggerHandler<HttpTrigger>;
  readonly sentry: TriggerHandler<SentryTrigger>;
  readonly schedule: TriggerHandler<ScheduleTrigger>;
};

export class TriggerHandlers extends Context.Service<TriggerHandlers, TriggerHandlersShape>()(
  "auto/TriggerHandlers",
) {}

/** An automation's trigger handler with its trigger applied, so a caller need not know the kind. */
export type AutomationTrigger = {
  /** The `source` of the deliveries it handles. */
  readonly source: DeliverySource;
  readonly evaluation: "sync" | "async";
  readonly verify: (request: HookRequest) => Effect.Effect<void, HookRejected | TriggerFailed>;
  readonly evaluate: (delivery: Delivery) => Effect.Effect<Evaluation, TriggerFailed>;
};

/** A trigger handler with this automation and trigger applied. */
export const appliedTrigger = <T extends Automation["trigger"]>(
  handler: TriggerHandler<T>,
  automation: Automation,
  trigger: T,
): AutomationTrigger => ({
  source: trigger.kind,
  evaluation: handler.evaluation,
  verify: (request) => handler.verify({ automation, trigger, request }),
  evaluate: (delivery) => handler.evaluate({ automation, trigger, delivery }),
});

/** The handler of the automation's trigger kind. */
export const triggerOf = (
  handlers: TriggerHandlersShape,
  automation: Automation,
): AutomationTrigger => {
  const trigger = automation.trigger;
  switch (trigger.kind) {
    case "http":
      return appliedTrigger(handlers.http, automation, trigger);
    case "sentry":
      return appliedTrigger(handlers.sentry, automation, trigger);
    case "schedule":
      return appliedTrigger(handlers.schedule, automation, trigger);
  }
};
