/**
 * The API Worker: the portable routes in `src/api.ts` hosted on Cloudflare,
 * backed by D1. Background work (async trigger evaluation) runs in
 * `waitUntil`, so it outlives the response without blocking it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Duration, Effect, Exit, Layer, Scope } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { apiRoutes } from "../../api.ts";
import { coreLive } from "../../core/app.ts";
import { Background } from "../../core/background.ts";
import { fetchNotificationSender } from "../../core/notificationSender.ts";
import { Scheduler } from "../../core/scheduler.ts";
import { fetchSentryApi } from "../../core/sentryApi.ts";
import { signInLayer } from "../signIn/betterAuth.ts";
import { ServerConfig, serverConfigLayer, warnAboutServerConfig } from "../serverConfig.ts";
import { Database } from "./database.ts";
import { d1Stores } from "../d1/index.ts";

/** Background work kept alive by the current request's `waitUntil`. */
const waitUntilBackground = Layer.effect(
  Background,
  Effect.gen(function* () {
    const runtime = yield* RuntimeContext;
    return Background.of({
      run: (effect) =>
        Cloudflare.waitUntil(effect).pipe(Effect.provideService(RuntimeContext, runtime)),
    });
  }),
);

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  {
    main: import.meta.url,
    compatibility: {
      date: "2026-10-04",
      // Better Auth needs `node:async_hooks`.
      flags: ["enable_request_signal", "request_signal_passthrough", "nodejs_compat"],
    },
  },
  Effect.gen(function* () {
    const d1 = yield* Cloudflare.D1.QueryDatabase(Database);
    const config = yield* ServerConfig;
    yield* warnAboutServerConfig(config);
    const stores = Layer.unwrap(d1.raw.pipe(Effect.map(d1Stores)));
    const signIn = Layer.unwrap(
      d1.raw.pipe(
        Effect.map((database) =>
          signInLayer(config.signIn, { database, ipHeader: "cf-connecting-ip" }),
        ),
      ),
    );
    const services = signIn.pipe(
      Layer.provideMerge(coreLive),
      Layer.provideMerge(
        Layer.mergeAll(
          stores,
          serverConfigLayer(config),
          waitUntilBackground,
          fetchSentryApi,
          fetchNotificationSender,
        ),
      ),
    );
    // The D1 binding and `waitUntil` can only be reached from a request, so the services are
    // built by the first one and shared by every later request of the isolate. Nothing in them
    // needs a finalizer, so their scope stays open (workerd has no isolate teardown). Only a
    // success is kept: a build that fails (or is interrupted) is retried by the next request.
    const buildScope = yield* Scope.make();
    const built = yield* Effect.cachedWithTTL(Layer.buildWithScope(services, buildScope), (exit) =>
      Exit.isSuccess(exit) ? Duration.infinity : Duration.zero,
    );
    const handler = yield* HttpRouter.toHttpEffect(apiRoutes);
    // Cloudflare Cron Triggers fire every minute; each tick claims at most one
    // due slot per automation. Failures are logged, never retried by Cloudflare.
    yield* Cloudflare.Workers.cron("* * * * *", () =>
      built.pipe(
        Effect.flatMap((context) =>
          Effect.flatMap(Scheduler, (scheduler) => scheduler.tick()).pipe(
            Effect.provideContext(context),
            Effect.catchCause((cause) => Effect.logError("scheduled tick failed", cause)),
          ),
        ),
        Effect.asVoid,
      ),
    );
    return {
      fetch: built.pipe(Effect.flatMap((context) => handler.pipe(Effect.provideContext(context)))),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.D1.QueryDatabaseBinding, Cloudflare.Workers.CronEventSourceLive),
    ),
  ),
) {}
