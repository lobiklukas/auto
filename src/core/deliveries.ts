/**
 * Hook requests: verify them with the automation's trigger handler, record
 * every one as a delivery, evaluate it (before or after the response) and
 * queue the run it asks for. A manual run is recorded and queued the same
 * way, past the trigger. Deliveries can be listed and replayed.
 */
import { Context, Effect, Layer, Result, Schema } from "effect";
import {
  type Automation,
  AutomationNotFound,
  type AutomationStorageError,
} from "../domain/Automation.ts";
import {
  DEFAULT_DELIVERY_LIST_LIMIT,
  type Delivery,
  DELIVERY_HEADER_ALLOWLIST,
  DeliveryNotFound,
  DeliveryNotReplayable,
  type DeliveryStatus,
  type DeliveryStorageError,
  HookRejected,
  type HookResponse,
  InvalidHookBody,
  type ManualRunInput,
  TriggerFailed,
} from "../domain/Delivery.ts";
import type { AutomationId, DeliveryId, Timestamp } from "../domain/Ids.ts";
import type { RunStorageError } from "../domain/Run.ts";
import { type ScheduleTrigger, scheduleEvent } from "../domain/Schedule.ts";
import { Background } from "./background.ts";
import { mintDeliveryId } from "./ids.ts";
import { Runs } from "./runs.ts";
import { AutomationStore, DeliveryStore } from "./stores.ts";
import { nowIso } from "./time.ts";
import {
  appliedTrigger,
  type AutomationTrigger,
  Evaluation,
  type HookRequest,
  TriggerHandlers,
  triggerOf,
} from "./triggers/handler.ts";
import { manualTrigger } from "./triggers/manual.ts";

export type DeliveryListInput = {
  readonly automationId?: AutomationId | undefined;
  readonly status?: DeliveryStatus | undefined;
  /** A `DeliveryListLimit`; default `DEFAULT_DELIVERY_LIST_LIMIT`. */
  readonly limit?: number | undefined;
};

type StorageError = AutomationStorageError | DeliveryStorageError | RunStorageError;

export type DeliveriesShape = {
  readonly receive: (input: {
    readonly automationId: AutomationId;
    readonly request: HookRequest;
  }) => Effect.Effect<
    HookResponse,
    AutomationNotFound | HookRejected | InvalidHookBody | TriggerFailed | StorageError
  >;
  /** An operator's run of the automation with this event: recorded as a `manual` delivery, past the trigger. */
  readonly runManually: (
    automationId: AutomationId,
    input: ManualRunInput,
  ) => Effect.Effect<HookResponse, AutomationNotFound | StorageError>;
  /**
   * Records a due schedule slot as a `schedule` delivery and queues its run,
   * with the slot's `ScheduleEvent` and dedupe key `schedule:<scheduledFor>`.
   * A disabled automation's delivery is recorded `ignored`.
   */
  readonly recordScheduled: (input: {
    readonly automation: Automation;
    readonly trigger: ScheduleTrigger;
    readonly scheduledFor: Timestamp;
  }) => Effect.Effect<HookResponse, DeliveryStorageError | RunStorageError>;
  readonly list: (
    input: DeliveryListInput,
  ) => Effect.Effect<ReadonlyArray<Delivery>, DeliveryStorageError>;
  readonly get: (
    id: DeliveryId,
  ) => Effect.Effect<Delivery, DeliveryNotFound | DeliveryStorageError>;
  /** A new delivery evaluated from the stored body; skips verification. A manual one runs again. */
  readonly replay: (
    id: DeliveryId,
  ) => Effect.Effect<
    Delivery,
    DeliveryNotFound | DeliveryNotReplayable | AutomationNotFound | StorageError
  >;
};

export class Deliveries extends Context.Service<Deliveries, DeliveriesShape>()("auto/Deliveries") {}

const ParsedBody = Schema.fromJsonString(Schema.Unknown);

const pickHeaders = (headers: Readonly<Record<string, string>>): Record<string, string> => {
  const kept: Record<string, string> = {};
  for (const name of DELIVERY_HEADER_ALLOWLIST) {
    const value = headers[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
};

const bodySize = (rawBody: string): number => new TextEncoder().encode(rawBody).byteLength;

/** A delivery evaluated without a run. */
const closed = (
  delivery: Delivery,
  status: "failed" | "ignored",
  reason: string,
): HookResponse => ({ delivery: { ...delivery, status, reason }, run: null });

/** A new delivery of the automation, waiting for its trigger's evaluation. */
const pendingDelivery = Effect.fn("Deliveries.pendingDelivery")(function* (
  automation: Automation,
  trigger: AutomationTrigger,
  input: Pick<Delivery, "headers" | "body" | "dedupeKey">,
) {
  const pending: Delivery = {
    ...input,
    id: yield* mintDeliveryId,
    automationId: automation.id,
    source: trigger.source,
    status: "pending",
    reason: null,
    receivedAt: yield* nowIso,
    evaluatedAt: null,
    event: null,
    runId: null,
  };
  return pending;
});

const make = Effect.gen(function* () {
  const store = yield* DeliveryStore;
  const automations = yield* AutomationStore;
  const runs = yield* Runs;
  const handlers = yield* TriggerHandlers;
  const background = yield* Background;

  const findAutomation = Effect.fn("Deliveries.findAutomation")(function* (id: AutomationId) {
    const automation = yield* automations.get(id);
    if (automation === undefined) return yield* new AutomationNotFound({ id });
    return automation;
  });

  /** Queues the run an accepted evaluation asks for; the delivery records the outcome. */
  const queueRun = (
    automation: Automation,
    delivery: Delivery,
    accepted: { readonly event: unknown; readonly dedupeKey: string | null },
  ): Effect.Effect<HookResponse, RunStorageError> =>
    runs.enqueue({ automation, ...accepted, deliveryId: delivery.id }).pipe(
      Effect.map((queued): HookResponse => ({
        delivery: {
          ...delivery,
          ...accepted,
          status: "accepted",
          reason: queued.duplicate ? `duplicate of ${queued.run.id}` : null,
          runId: queued.run.id,
        },
        run: queued.run,
      })),
      Effect.catchTag("AutomationNotFound", () =>
        Effect.succeed(closed({ ...delivery, ...accepted }, "ignored", "automation was deleted")),
      ),
    );

  /** What the trigger makes of the delivery: a queued run, or why there is none. */
  const evaluate = Effect.fn("Deliveries.evaluate")(function* (
    automation: Automation,
    trigger: AutomationTrigger,
    delivery: Delivery,
  ) {
    const outcome = yield* Effect.result(trigger.evaluate(delivery));
    return yield* Result.match(outcome, {
      onFailure: (error) => Effect.succeed(closed(delivery, "failed", error.message)),
      onSuccess: Evaluation.$match({
        Ignore: ({ reason }) => Effect.succeed(closed(delivery, "ignored", reason)),
        Accept: ({ event, dedupeKey }) => queueRun(automation, delivery, { event, dedupeKey }),
      }),
    });
  });

  /**
   * Evaluates a stored pending delivery and records how it ended. If queueing
   * its run fails, it is recorded `failed` (replayable) and the error goes on.
   * Once a run is queued the outcome stands: if recording it fails, the
   * delivery stays `pending` (the run's `deliveryId` still points to it).
   */
  const settle = Effect.fn("Deliveries.settle")(function* (
    automation: Automation,
    trigger: AutomationTrigger,
    pending: Delivery,
  ) {
    const delivery: Delivery = { ...pending, evaluatedAt: yield* nowIso };
    const settled = yield* evaluate(automation, trigger, delivery).pipe(
      Effect.catch((error) =>
        store
          .update(closed(delivery, "failed", error.message).delivery)
          .pipe(Effect.andThen(Effect.fail(error))),
      ),
    );
    yield* store
      .update(settled.delivery)
      .pipe(
        Effect.catch((error) =>
          settled.run === null
            ? Effect.fail(error)
            : Effect.logWarning(
                `queued ${settled.run.id} but could not record delivery ${delivery.id} as ${settled.delivery.status}: ${error.message}`,
              ),
        ),
      );
    return settled;
  });

  /** Stores a verified delivery and evaluates it now or in the background. */
  const accept = Effect.fn("Deliveries.accept")(function* (
    automation: Automation,
    trigger: AutomationTrigger,
    pending: Delivery,
  ) {
    if (!automation.enabled) {
      const ignored: Delivery = {
        ...pending,
        status: "ignored",
        reason: "automation is disabled",
        evaluatedAt: yield* nowIso,
      };
      yield* store.insert(ignored);
      return { delivery: ignored, run: null };
    }
    yield* store.insert(pending);
    if (trigger.evaluation === "sync") return yield* settle(automation, trigger, pending);
    yield* background.run(
      settle(automation, trigger, pending).pipe(
        Effect.catchCause((cause) => Effect.logError("delivery evaluation failed", cause)),
        Effect.asVoid,
      ),
    );
    return { delivery: pending, run: null };
  });

  /**
   * How a delivery is evaluated again: a manual one runs again with its key,
   * any other goes through the automation's current trigger, which works out
   * the key.
   */
  const replayed = (
    automation: Automation,
    source: Delivery,
  ): { readonly trigger: AutomationTrigger; readonly dedupeKey: string | null } =>
    source.source === "manual"
      ? { trigger: manualTrigger, dedupeKey: source.dedupeKey }
      : { trigger: triggerOf(handlers, automation), dedupeKey: null };

  const receive = Effect.fn("Deliveries.receive")(function* (input: {
    readonly automationId: AutomationId;
    readonly request: HookRequest;
  }) {
    const automation = yield* findAutomation(input.automationId);
    const trigger = triggerOf(handlers, automation);
    const base = yield* pendingDelivery(automation, trigger, {
      headers: pickHeaders(input.request.headers),
      body: null,
      dedupeKey: null,
    });
    const notStored = `body of ${bodySize(input.request.rawBody)} bytes not stored`;
    const reject = (reason: string) =>
      store.insert({ ...base, status: "rejected", reason, evaluatedAt: base.receivedAt });

    const verified = yield* Effect.result(trigger.verify(input.request));
    if (Result.isFailure(verified)) {
      const error = verified.failure;
      const reason =
        error._tag === "HookRejected"
          ? `${error.message} (${notStored})`
          : `verification failed: ${error.message} (${notStored})`;
      yield* reject(reason);
      return yield* error;
    }
    const raw = input.request.rawBody.trim() === "" ? "{}" : input.request.rawBody;
    const parsed = yield* Effect.result(Schema.decodeUnknownEffect(ParsedBody)(raw));
    if (Result.isFailure(parsed)) {
      yield* reject(`body is not valid JSON (${notStored})`);
      return yield* new InvalidHookBody({ message: "the hook body must be JSON" });
    }
    return yield* accept(automation, trigger, { ...base, body: parsed.success });
  });

  const runManually = Effect.fn("Deliveries.runManually")(function* (
    automationId: AutomationId,
    input: ManualRunInput,
  ) {
    const automation = yield* findAutomation(automationId);
    const pending = yield* pendingDelivery(automation, manualTrigger, {
      headers: {},
      body: input.event,
      dedupeKey: input.dedupeKey ?? null,
    });
    return yield* accept(automation, manualTrigger, pending);
  });

  const recordScheduled = Effect.fn("Deliveries.recordScheduled")(function* (input: {
    readonly automation: Automation;
    readonly trigger: ScheduleTrigger;
    readonly scheduledFor: Timestamp;
  }) {
    const trigger = appliedTrigger(handlers.schedule, input.automation, input.trigger);
    const event = scheduleEvent(input.trigger, input.scheduledFor);
    const pending = yield* pendingDelivery(input.automation, trigger, {
      headers: {},
      body: event,
      dedupeKey: `schedule:${input.scheduledFor}`,
    });
    return yield* accept(input.automation, trigger, pending);
  });

  const list = Effect.fn("Deliveries.list")(function* (input: DeliveryListInput) {
    return yield* store.list({
      automationId: input.automationId,
      status: input.status,
      limit: input.limit ?? DEFAULT_DELIVERY_LIST_LIMIT,
    });
  });

  const get = Effect.fn("Deliveries.get")(function* (id: DeliveryId) {
    const found = yield* store.get(id);
    if (found === undefined) return yield* new DeliveryNotFound({ id });
    return found;
  });

  const replay = Effect.fn("Deliveries.replay")(function* (id: DeliveryId) {
    const source = yield* get(id);
    if (source.status === "rejected") {
      return yield* new DeliveryNotReplayable({
        id,
        message: "a rejected delivery has no stored body",
      });
    }
    const automation = yield* findAutomation(source.automationId);
    const { trigger, dedupeKey } = replayed(automation, source);
    const pending = yield* pendingDelivery(automation, trigger, {
      headers: source.headers,
      body: source.body,
      dedupeKey,
    });
    const result = yield* accept(automation, trigger, pending);
    return result.delivery;
  });

  return Deliveries.of({ receive, runManually, recordScheduled, list, get, replay });
});

export const DeliveriesLive = Layer.effect(Deliveries, make);
