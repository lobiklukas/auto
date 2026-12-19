/**
 * One request to `/hooks/:automationId`, recorded whatever its outcome, one
 * manual run (`POST /api/automations/:id/runs`, source `manual`), or one due
 * schedule slot (source `schedule`).
 *
 * - pending  stored, evaluation not finished (async trigger kinds)
 * - accepted a run was queued, or deduplicated onto an existing run (runId set)
 * - ignored  a filter or a disabled automation said no (reason says which)
 * - rejected authentication failed, or the body is not JSON; the body is not stored, only
 *            its size (in the reason)
 * - failed   evaluation crashed (reason); can be replayed
 */
import { Schema } from "effect";
import { AutomationId, DeliveryId, RunId, Timestamp } from "./Ids.ts";
import { Run } from "./Run.ts";
import { TriggerKind } from "./Trigger.ts";

/** What sent a delivery: a trigger kind's hook or schedule slot, or an operator's manual run. */
export const DeliverySource = Schema.Union([TriggerKind, Schema.Literal("manual")]);
export type DeliverySource = typeof DeliverySource.Type;

export const DeliveryStatus = Schema.Literals([
  "pending",
  "accepted",
  "ignored",
  "rejected",
  "failed",
]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

/** The request headers a delivery keeps; everything else is dropped. */
export const DELIVERY_HEADER_ALLOWLIST = [
  "content-type",
  "user-agent",
  "sentry-hook-resource",
  "sentry-hook-timestamp",
  "request-id",
] as const;

export const Delivery = Schema.Struct({
  id: DeliveryId,
  automationId: AutomationId,
  source: DeliverySource,
  status: DeliveryStatus,
  reason: Schema.NullOr(Schema.String),
  receivedAt: Timestamp,
  evaluatedAt: Schema.NullOr(Timestamp),
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.Unknown,
  /** The normalized event handed to the run. */
  event: Schema.Unknown,
  dedupeKey: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(RunId),
});
export type Delivery = typeof Delivery.Type;

/** The `202` answer of `POST /hooks/:id`; `run` is null until an async trigger is evaluated. */
export const HookResponse = Schema.Struct({ delivery: Delivery, run: Schema.NullOr(Run) });
export type HookResponse = typeof HookResponse.Type;

export const MAX_DEDUPE_KEY_CHARS = 256;

/** The key a manual run is deduplicated by, e.g. `sentry:<issueId>` to line up with a Sentry trigger's runs. */
export const DedupeKey = Schema.Trim.pipe(
  Schema.check(
    Schema.isNonEmpty({ message: "dedupeKey must not be blank" }),
    Schema.isMaxLength(MAX_DEDUPE_KEY_CHARS, {
      message: `dedupeKey must be at most ${MAX_DEDUPE_KEY_CHARS} characters`,
    }),
  ),
);

/** The body of `POST /api/automations/:id/runs`: the run's event; without a `dedupeKey` it is never deduplicated. */
export const ManualRunInput = Schema.Struct({
  event: Schema.Unknown,
  dedupeKey: Schema.optional(DedupeKey),
});
export type ManualRunInput = typeof ManualRunInput.Type;

export const DEFAULT_DELIVERY_LIST_LIMIT = 50;
export const MAX_DELIVERY_LIST_LIMIT = 500;

/** How many deliveries one list returns. */
export const DeliveryListLimit = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_DELIVERY_LIST_LIMIT })),
);

export class DeliveryNotFound extends Schema.TaggedError<DeliveryNotFound>()("DeliveryNotFound", {
  id: Schema.String,
}) {}

/** The trigger's verification failed (bad token or signature): 401, delivery recorded as rejected. */
export class HookRejected extends Schema.TaggedError<HookRejected>()("HookRejected", {
  message: Schema.String,
}) {}

/** The hook body is not JSON: 400, delivery recorded as rejected. */
export class InvalidHookBody extends Schema.TaggedError<InvalidHookBody>()("InvalidHookBody", {
  message: Schema.String,
}) {}

export class DeliveryStorageError extends Schema.TaggedError<DeliveryStorageError>()(
  "DeliveryStorageError",
  { message: Schema.String },
) {}

/** A rejected delivery has no stored body, so it cannot be replayed. */
export class DeliveryNotReplayable extends Schema.TaggedError<DeliveryNotReplayable>()(
  "DeliveryNotReplayable",
  { id: Schema.String, message: Schema.String },
) {}

/** A trigger handler could not verify or evaluate a delivery (not the sender's fault). */
export class TriggerFailed extends Schema.TaggedError<TriggerFailed>()("TriggerFailed", {
  message: Schema.String,
}) {}
