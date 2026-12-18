/** Delivery routes and the public hook endpoint. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Deliveries } from "../core/deliveries.ts";
import { AutomationNotFound } from "../domain/Automation.ts";
import { AutomationId, DeliveryId } from "../domain/Ids.ts";
import { Delivery, DeliveryListLimit, DeliveryStatus, HookResponse } from "../domain/Delivery.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute, publicRoute } from "./auth.ts";
import { json } from "./respond.ts";

const IdPath = Schema.Struct({ id: DeliveryId });
const DeliveryList = Schema.Array(Delivery);

const ListQuery = Schema.Struct({
  automationId: Schema.optional(AutomationId),
  status: Schema.optional(DeliveryStatus),
  limit: Schema.optional(Schema.NumberFromString.pipe(Schema.decodeTo(DeliveryListLimit))),
});

const list = adminRoute(
  "GET",
  PATTERNS.deliveries,
  Effect.gen(function* () {
    const query = yield* HttpRouter.schemaParams(ListQuery);
    const deliveries = yield* Deliveries;
    return yield* json(DeliveryList, yield* deliveries.list(query));
  }),
);

const get = adminRoute(
  "GET",
  PATTERNS.delivery,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const deliveries = yield* Deliveries;
    return yield* json(Delivery, yield* deliveries.get(id));
  }),
);

const replay = adminRoute(
  "POST",
  PATTERNS.deliveryReplay,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const deliveries = yield* Deliveries;
    return yield* json(Delivery, yield* deliveries.replay(id));
  }),
);

const searchParams = (url: string): Record<string, string> =>
  Object.fromEntries(new URL(url, "http://auto.invalid").searchParams);

/**
 * Public: each trigger kind verifies its own requests. Answers 202 with the
 * delivery and its run; a malformed id is an unknown automation (404), like any other.
 */
const hook = publicRoute(
  "POST",
  PATTERNS.hook,
  Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const id = yield* Schema.decodeUnknownEffect(AutomationId)(params["id"]).pipe(
      Effect.mapError(() => new AutomationNotFound({ id: params["id"] ?? "" })),
    );
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text;
    const deliveries = yield* Deliveries;
    const result = yield* deliveries.receive({
      automationId: id,
      request: { headers: { ...request.headers }, query: searchParams(request.url), rawBody },
    });
    return yield* json(HookResponse, result, 202);
  }),
);

export const deliveryRoutes = Layer.mergeAll(list, get, replay, hook);
