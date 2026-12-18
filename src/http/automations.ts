/** Automation CRUD routes. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Automations } from "../core/automations.ts";
import { AutomationInput, AutomationPatch } from "../domain/Automation.ts";
import { AutomationId } from "../domain/Ids.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json } from "./respond.ts";

const IdPath = Schema.Struct({ id: AutomationId });

const list = adminRoute(
  "GET",
  PATTERNS.automations,
  Effect.gen(function* () {
    const automations = yield* Automations;
    return json(yield* automations.list());
  }),
);

const create = adminRoute(
  "POST",
  PATTERNS.automations,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: AutomationInput }));
    const automations = yield* Automations;
    return json(yield* automations.create(body), 201);
  }),
);

const get = adminRoute(
  "GET",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const automations = yield* Automations;
    return json(yield* automations.get(id));
  }),
);

const patch = adminRoute(
  "PATCH",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: AutomationPatch }));
    const automations = yield* Automations;
    return json(yield* automations.patch(id, body));
  }),
);

const remove = adminRoute(
  "DELETE",
  PATTERNS.automation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const automations = yield* Automations;
    yield* automations.remove(id);
    return json({ ok: true });
  }),
);

export const automationRoutes = Layer.mergeAll(list, create, get, patch, remove);
