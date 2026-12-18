/**
 * The API Worker: the portable routes in `src/api.ts` hosted on Cloudflare,
 * backed by D1 (automations, runs) and the HTTP executor client.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { apiRoutes } from "../../api.ts";
import { EXECUTOR_URL } from "../../constants.ts";
import { appLive } from "../../core/app.ts";
import { httpExecutorLive } from "../executor.ts";
import { Database } from "./database.ts";
import { automationStoreD1, runStoreD1 } from "./d1.ts";

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  {
    main: import.meta.url,
    compatibility: {
      date: "2026-10-04",
      flags: ["enable_request_signal", "request_signal_passthrough"],
    },
  },
  Effect.gen(function* () {
    const d1 = yield* Cloudflare.D1.QueryDatabase(Database);
    const infrastructure = Layer.mergeAll(
      automationStoreD1(d1),
      runStoreD1(d1),
      httpExecutorLive(EXECUTOR_URL),
    );
    const handler = yield* HttpRouter.toHttpEffect(apiRoutes);
    return { fetch: handler.pipe(Effect.provide(appLive(infrastructure))) };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
