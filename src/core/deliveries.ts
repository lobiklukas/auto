/**
 * Hook requests: verify them with the automation's trigger handler, record
 * every one as a delivery, evaluate it (before or after the response) and
 * queue the run it asks for. Deliveries can be listed and replayed.
 */
import { Context, Effect, Layer, Schema } from "effect";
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
  InvalidHookBody,
  MAX_DELIVERY_LIST_LIMIT,
  TriggerFailed,
} from "../domain/Delivery.ts";
import type { AutomationId, DeliveryId } from "../domain/Ids.ts";
import type { Run, RunStorageError } from "../domain/Run.ts";
import type { Trigger } from "../domain/Trigger.ts";
import { Background } from "./background.ts";
import { mintDeliveryId } from "./ids.ts";
import { Runs } from "./runs.ts";
import { AutomationStore, DeliveryStore } from "./stores.ts";
import { nowIso } from "./time.ts";
import { type Evaluation, type HookRequest, TriggerHandlers } from "./triggers/handler.ts";

export type HookResult = { readonly delivery: Delivery; readonly run: Run | null };

export type DeliveryListInput = {
  readonly automationId?: AutomationId | undefined;
  readonly status?: DeliveryStatus | undefined;
  readonly limit?: number | undefined;
};

type StorageError = AutomationStorageError | DeliveryStorageError | RunStorageError;

export type DeliveriesShape = {
  readonly receive: (input: {
    readonly automationId: AutomationId;
    readonly request: HookRequest;
  }) => Effect.Effect<
    HookResult,
    AutomationNotFound | HookRejected | InvalidHookBody | TriggerFailed | StorageError
  >;
  readonly list: (
    input: DeliveryListInput,
  ) => Effect.Effect<ReadonlyArray<Delivery>, DeliveryStorageError>;
  readonly get: (
    id: DeliveryId,
  ) => Effect.Effect<Delivery, DeliveryNotFound | DeliveryStorageError>;
  /** A new delivery evaluated from the stored body; skips verification. */
  readonly replay: (
    id: DeliveryId,
  ) => Effect.Effect<
    Delivery,
    DeliveryNotFound | DeliveryNotReplayable | AutomationNotFound | StorageError
  >;
};

export class Deliveries extends Context.Service<Deliveries, DeliveriesShape>()("auto/Deliveries") {}

/** A trigger handler with its trigger applied, so the caller need not know the kind. */
type BoundHandler = {
  readonly evaluation: "sync" | "async";
  readonly verify: (request: HookRequest) => Effect.Effect<void, HookRejected | TriggerFailed>;
  readonly evaluate: (delivery: Delivery) => Effect.Effect<Evaluation, TriggerFailed>;
};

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

const make = Effect.gen(function* () {
  const store = yield* DeliveryStore;
  const automations = yield* AutomationStore;
  const runs = yield* Runs;
  const handlers = yield* TriggerHandlers;
  const background = yield* Background;

  const bind = (automation: Automation, trigger: Trigger): BoundHandler => {
    switch (trigger.kind) {
      case "http":
        return {
          evaluation: handlers.http.evaluation,
          verify: (request) => handlers.http.verify({ automation, trigger, request }),
          evaluate: (delivery) => handlers.http.evaluate({ automation, trigger, delivery }),
        };
      case "sentry":
        return {
          evaluation: handlers.sentry.evaluation,
          verify: (request) => handlers.sentry.verify({ automation, trigger, request }),
          evaluate: (delivery) => handlers.sentry.evaluate({ automation, trigger, delivery }),
        };
    }
  };

  const findAutomation = Effect.fn("Deliveries.findAutomation")(function* (id: AutomationId) {
    const automation = yield* automations.get(id);
    if (automation === undefined) return yield* new AutomationNotFound({ id });
    return automation;
  });

  const settle = Effect.fn("Deliveries.settle")(function* (
    automation: Automation,
    handler: BoundHandler,
    delivery: Delivery,
  ) {
    const outcome = yield* Effect.result(handler.evaluate(delivery));
    const evaluatedAt = yield* nowIso;
    let settled: Delivery;
    let run: Run | null = null;
    if (outcome._tag === "Failure") {
      settled = { ...delivery, status: "failed", reason: outcome.failure.message, evaluatedAt };
    } else if (outcome.success._tag === "Ignore") {
      settled = { ...delivery, status: "ignored", reason: outcome.success.reason, evaluatedAt };
    } else {
      const { event, dedupeKey } = outcome.success;
      const queued = yield* runs.enqueue({ automation, event, dedupeKey, deliveryId: delivery.id });
      run = queued.run;
      settled = {
        ...delivery,
        status: "accepted",
        reason: queued.duplicate ? `duplicate of ${queued.run.id}` : null,
        evaluatedAt,
        event,
        dedupeKey,
        runId: queued.run.id,
      };
    }
    yield* store.update(settled);
    return { delivery: settled, run };
  });

  /** Stores a verified delivery and evaluates it now or in the background. */
  const accept = Effect.fn("Deliveries.accept")(function* (
    automation: Automation,
    handler: BoundHandler,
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
    if (handler.evaluation === "sync") return yield* settle(automation, handler, pending);
    yield* background.run(
      settle(automation, handler, pending).pipe(
        Effect.catch((error) =>
          nowIso.pipe(
            Effect.flatMap((evaluatedAt) =>
              store.update({ ...pending, status: "failed", reason: error.message, evaluatedAt }),
            ),
          ),
        ),
        Effect.catchCause((cause) => Effect.logError("delivery evaluation failed", cause)),
        Effect.asVoid,
      ),
    );
    return { delivery: pending, run: null };
  });

  const receive = Effect.fn("Deliveries.receive")(function* (input: {
    readonly automationId: AutomationId;
    readonly request: HookRequest;
  }) {
    const automation = yield* findAutomation(input.automationId);
    const handler = bind(automation, automation.trigger);
    const receivedAt = yield* nowIso;
    const base: Delivery = {
      id: yield* mintDeliveryId,
      automationId: automation.id,
      source: automation.trigger.kind,
      status: "pending",
      reason: null,
      receivedAt,
      evaluatedAt: null,
      headers: pickHeaders(input.request.headers),
      body: null,
      event: null,
      dedupeKey: null,
      runId: null,
    };
    const notStored = `body of ${bodySize(input.request.rawBody)} bytes not stored`;
    const reject = (reason: string) =>
      store.insert({ ...base, status: "rejected", reason, evaluatedAt: receivedAt });

    const verified = yield* Effect.result(handler.verify(input.request));
    if (verified._tag === "Failure") {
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
    if (parsed._tag === "Failure") {
      yield* reject(`body is not valid JSON (${notStored})`);
      return yield* new InvalidHookBody({ message: "the hook body must be JSON" });
    }
    return yield* accept(automation, handler, { ...base, body: parsed.success });
  });

  const list = Effect.fn("Deliveries.list")(function* (input: DeliveryListInput) {
    const limit =
      input.limit === undefined
        ? DEFAULT_DELIVERY_LIST_LIMIT
        : Math.min(Math.max(Math.trunc(input.limit), 1), MAX_DELIVERY_LIST_LIMIT);
    return yield* store.list({ automationId: input.automationId, status: input.status, limit });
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
    const pending: Delivery = {
      ...source,
      id: yield* mintDeliveryId,
      source: automation.trigger.kind,
      status: "pending",
      reason: null,
      receivedAt: yield* nowIso,
      evaluatedAt: null,
      event: null,
      dedupeKey: null,
      runId: null,
    };
    const result = yield* accept(automation, bind(automation, automation.trigger), pending);
    return result.delivery;
  });

  return Deliveries.of({ receive, list, get, replay });
});

export const DeliveriesLive = Layer.effect(Deliveries, make);
