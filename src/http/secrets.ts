/** Secret routes. Responses are `Secret` records, which never carry a value. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Secrets } from "../core/secrets.ts";
import { SecretId } from "../domain/Ids.ts";
import { SecretInput, SecretUpdate } from "../domain/Secret.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json } from "./respond.ts";

const IdPath = Schema.Struct({ id: SecretId });

const list = adminRoute(
  "GET",
  PATTERNS.secrets,
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    return json(yield* secrets.list());
  }),
);

const create = adminRoute(
  "POST",
  PATTERNS.secrets,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: SecretInput }));
    const secrets = yield* Secrets;
    return json(yield* secrets.create(body), 201);
  }),
);

const get = adminRoute(
  "GET",
  PATTERNS.secret,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const secrets = yield* Secrets;
    return json(yield* secrets.get(id));
  }),
);

const update = adminRoute(
  "PATCH",
  PATTERNS.secret,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: SecretUpdate }));
    const secrets = yield* Secrets;
    return json(yield* secrets.update(id, body));
  }),
);

const remove = adminRoute(
  "DELETE",
  PATTERNS.secret,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const secrets = yield* Secrets;
    yield* secrets.remove(id);
    return json({ ok: true });
  }),
);

export const secretRoutes = Layer.mergeAll(list, create, get, update, remove);
