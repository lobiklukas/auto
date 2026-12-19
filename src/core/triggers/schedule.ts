/**
 * The `schedule` trigger: due slots are claimed by the scheduler
 * (`core/scheduler.ts`), never posted to the hook. A hook request is refused,
 * so it is recorded as a `rejected` delivery. A stored schedule delivery (or
 * its replay) evaluates to its stored event.
 */
import { Effect } from "effect";
import { HookRejected } from "../../domain/Delivery.ts";
import type { ScheduleTrigger } from "../../domain/Schedule.ts";
import { Evaluation, type TriggerHandler } from "./handler.ts";

export const makeScheduleTriggerHandler = Effect.succeed<TriggerHandler<ScheduleTrigger>>({
  evaluation: "sync",
  verify: () =>
    Effect.fail(new HookRejected({ message: "this automation runs on a schedule, not a hook" })),
  evaluate: ({ delivery }) =>
    Effect.succeed(Evaluation.Accept({ event: delivery.body, dedupeKey: delivery.dedupeKey })),
});
