/** Automation CRUD routes, and an operator's manual run of one. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Automations } from "../core/automations.ts";
import { Deliveries } from "../core/deliveries.ts";
import { Automation, AutomationInput, AutomationPatch } from "../domain/Automation.ts";
import { HookResponse, ManualRunInput } from "../domain/Delivery.ts";
import { AutomationId } from "../domain/Ids.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json, ok } from "./respond.ts";

const IdPath = Schema.Struct({ id: AutomationId });
const AutomationList = Schema.Array(Automation);

const list = adminRoute(
  "GET",
  PATTERNS.automations,
  Effect.gen(function* () {
    const automations = yield* Automations;
    return yield* json(AutomationList, yield* automations.list());
  }),
);

const create = adminRoute(
  "POST",
  PATTERNS.automations,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: AutomationInput }));
    const automations = yield* Automations;
    return yield* json(Automation, yield* automations.create(body), 201);
  }),
);

const get = adminRoute(
  "GET",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const automations = yield* Automations;
    return yield* json(Automation, yield* automations.get(id));
  }),
);

const patch = adminRoute(
  "PATCH",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: AutomationPatch }));
    const automations = yield* Automations;
    return yield* json(Automation, yield* automations.patch(id, body));
  }),
);

const remove = adminRoute(
  "DELETE",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const automations = yield* Automations;
    yield* automations.remove(id);
    return yield* ok;
  }),
);

/** Queues a run with the given event, past the trigger's verification and filters. */
const runManually = adminRoute(
  "POST",
  PATTERNS.automationRuns,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: ManualRunInput }));
    const deliveries = yield* Deliveries;
    return yield* json(HookResponse, yield* deliveries.runManually(id, body), 201);
  }),
);

export const automationRoutes = Layer.mergeAll(list, create, get, patch, remove, runManually);
