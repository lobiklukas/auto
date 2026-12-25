/**
 * The self-hosted server: the portable routes from `src/api.ts` for `/api/*`
 * and `/hooks/*`, the built UI (with the SPA fallback) for every other path,
 * the D1 stores over a SQLite file migrated at boot, background work as
 * fibers in the server's scope, a lease-expiry timer and the schedule ticker. It needs an
 * `HttpServer` and its platform services: Bun's in `main.ts`, Node's in tests.
 */
import { NodeSqliteDialect } from "@better-auth/kysely-adapter/node-sqlite-dialect";
import { Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect";
import * as Headers from "effect/http/Headers";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStaticServer from "effect/http/HttpStaticServer";
import { apiRoutes } from "../../api.ts";
import { coreLive } from "../../core/app.ts";
import { scopedBackground } from "../../core/background.ts";
import { expireLeasesPeriodically } from "../../core/leaseExpiry.ts";
import { fetchNotificationSender } from "../../core/notificationSender.ts";
import { runScheduleTicker } from "../../core/scheduler.ts";
import { fetchSentryApi } from "../../core/sentryApi.ts";
import { isApiRequestPath, PATTERNS } from "../../routes.ts";
import { d1Stores } from "../d1/index.ts";
import { type MigrationFailed, openMigratedSqlite } from "../d1/migrations.ts";
import { type SqliteOpenFailed, sqliteD1Client } from "../d1/sqlite.ts";
import { serverConfigLayer, warnAboutServerConfig } from "../serverConfig.ts";
import { signInLayer } from "../signIn/betterAuth.ts";
import type { SelfHostedConfig } from "./config.ts";

/** How long a stopping server lets background work (async trigger evaluation, notifications) finish. */
const BACKGROUND_DRAIN = "10 seconds";

export type SelfHostedOptions = {
  readonly config: SelfHostedConfig;
  /** The Vite build output (`dist/`). */
  readonly uiRoot: string;
};

/** The SQLite file, created and migrated; closed with the scope. */
const openDatabase = Effect.fn("SelfHostedServer.openDatabase")(function* (dbPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(path.resolve(dbPath)), { recursive: true });
  const { db, applied } = yield* openMigratedSqlite(dbPath);
  yield* Effect.logInfo(
    applied.length === 0
      ? `database ${dbPath} is up to date`
      : `database ${dbPath}: applied ${applied.join(", ")}`,
  );
  return db;
});

/**
 * The core services over the SQLite stores. The stores are built first, so
 * they close last: background work drains before the database closes.
 */
export const selfHostedServices = (config: SelfHostedConfig) =>
  Layer.unwrap(
    Effect.map(openDatabase(config.dbPath), (db) =>
      signInLayer(config.server.signIn, {
        // One connection for everything, so no transactions here (as on D1): one held across
        // awaits would take in the stores' statements.
        database: {
          dialect: new NodeSqliteDialect({ database: db }),
          type: "sqlite",
          transaction: false,
        },
        // Set by Caddy, which drops what a client sends (deploy/vm/Caddyfile).
        ipHeader: "x-forwarded-for",
      }).pipe(
        Layer.provideMerge(coreLive),
        Layer.provideMerge(
          Layer.mergeAll(
            serverConfigLayer(config.server),
            scopedBackground(BACKGROUND_DRAIN),
            fetchSentryApi,
            fetchNotificationSender,
          ),
        ),
        Layer.provideMerge(d1Stores(sqliteD1Client(db))),
      ),
    ),
  );

/** API and trigger paths go to the portable routes, everything else to the UI. */
const app = Effect.fn("SelfHostedServer.app")(function* (uiRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(path.join(uiRoot, "index.html")))) {
    yield* Effect.logWarning(`${uiRoot} has no index.html: build the UI (mise run build)`);
  }
  const api = yield* HttpRouter.toHttpEffect(apiRoutes);
  const ui = (yield* HttpStaticServer.make({ root: uiRoot, spa: true })).pipe(
    Effect.catch(HttpServerRespondable.toResponse),
  );
  return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    Option.exists(HttpServerRequest.toURL(request), (url) => isApiRequestPath(url.pathname))
      ? api
      : ui,
  );
});

/**
 * Every request is seen at the public origin, so `toURL` (and the cookie's `Secure`) match it.
 * Deliberately all of them, the worker's direct calls and the healthcheck included: a fixed origin
 * needs no list of trusted proxies, which a Docker network's addresses would make fragile.
 */
const atPublicUrl =
  (publicUrl: URL) =>
  <E, R>(httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.updateService(httpApp, HttpServerRequest.HttpServerRequest, (request) =>
      request.modify({
        protocol: publicUrl.protocol === "https:" ? "https" : "http",
        headers: Headers.set(request.headers, "host", publicUrl.host),
      }),
    );

/** Polls that would flood the log when they succeed: a worker claims every second, Docker checks health. */
const POLL_PATHS: ReadonlySet<string> = new Set([PATTERNS.executorClaim, PATTERNS.health]);

/** Logs each response (with the cause of a failure), except a poll that succeeded. */
const logResponses = <E, R>(httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  HttpMiddleware.logger(
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Option.exists(HttpServerRequest.toURL(request), (url) => POLL_PATHS.has(url.pathname))
        ? Effect.tap(httpApp, (response) =>
            response.status < 400 ? HttpMiddleware.withLoggerDisabled(Effect.void) : Effect.void,
          )
        : httpApp,
    ),
  );

export const selfHostedServer = (
  options: SelfHostedOptions,
): Layer.Layer<
  never,
  SqliteOpenFailed | MigrationFailed | PlatformError.PlatformError,
  HttpServer.HttpServer | HttpPlatform.HttpPlatform | FileSystem.FileSystem | Path.Path
> => {
  const { config } = options;
  const http = Layer.unwrap(
    app(options.uiRoot).pipe(
      Effect.map((handler) =>
        HttpServer.serve(handler, (httpApp) =>
          logResponses(
            Option.match(config.server.publicUrl, {
              onNone: () => httpApp,
              onSome: (publicUrl) => atPublicUrl(publicUrl)(httpApp),
            }),
          ),
        ),
      ),
    ),
  ).pipe(HttpServer.withLogAddress);
  const leaseExpiry = Layer.effectDiscard(Effect.forkScoped(expireLeasesPeriodically));
  const scheduleTicker = Layer.effectDiscard(Effect.forkScoped(runScheduleTicker));
  const warnings = Layer.effectDiscard(warnAboutServerConfig(config.server));
  return Layer.mergeAll(http, leaseExpiry, scheduleTicker, warnings).pipe(
    Layer.provide(selfHostedServices(config)),
  );
};
