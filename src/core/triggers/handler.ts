/**
 * The seam between a hook request and a run, one handler per trigger kind.
 * `verify` authenticates the raw request before anything is stored; `evaluate`
 * turns a stored delivery into an event to queue (or a reason to ignore it),
 * before the response (`sync`) or after it through `Background` (`async`).
 */
import { Context, Data, type Effect } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { Delivery, HookRejected, TriggerFailed } from "../../domain/Delivery.ts";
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
};

export class TriggerHandlers extends Context.Service<TriggerHandlers, TriggerHandlersShape>()(
  "auto/TriggerHandlers",
) {}
