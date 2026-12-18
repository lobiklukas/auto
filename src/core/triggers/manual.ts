/**
 * An operator's manual run (`POST /api/automations/:id/runs`): the admin route
 * authenticated it, so nothing is verified, and no filter applies. The
 * delivery's body is the event, and its `dedupeKey` (set when it was
 * recorded) is the run's.
 */
import { Effect } from "effect";
import { Evaluation, type AutomationTrigger } from "./handler.ts";

export const manualTrigger: AutomationTrigger = {
  source: "manual",
  evaluation: "sync",
  verify: () => Effect.void,
  evaluate: (delivery) =>
    Effect.succeed(Evaluation.Accept({ event: delivery.body, dedupeKey: delivery.dedupeKey })),
};
