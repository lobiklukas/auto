import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Redacted,
  References,
  Ref,
  Schema,
  Scope,
} from "effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import { Automations } from "../../core/automations.ts";
import { Background } from "../../core/background.ts";
import { DEFAULT_LEASE_MS } from "../../core/runQueue.ts";
import { Automation } from "../../domain/Automation.ts";
import { ErrorBody } from "../../http/respond.ts";
import { apiPaths } from "../../routes.ts";
import type { SelfHostedConfig } from "./config.ts";
import { selfHostedServer, selfHostedServices } from "./server.ts";

const ADMIN = "admin-token";
const INDEX_HTML = "<!doctype html><title>auto</title>";

/** A built UI and a database path in a temporary directory. */
const site = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-server-" });
  const uiRoot = path.join(dir, "dist");
  yield* fs.makeDirectory(path.join(uiRoot, "assets"), { recursive: true });
  yield* fs.writeFileString(path.join(uiRoot, "index.html"), INDEX_HTML);
  yield* fs.writeFileString(path.join(uiRoot, "assets", "app.js"), "console.log('auto')");
  return { uiRoot, dbPath: path.join(dir, "data", "auto.db") };
});

const config = (dbPath: string): SelfHostedConfig => ({
  server: {
    adminToken: Option.some(Redacted.make(ADMIN)),
    executorToken: Option.some(Redacted.make("executor-token")),
    secretKey: Option.none(),
    leaseMs: DEFAULT_LEASE_MS,
  },
  host: "127.0.0.1",
  port: 0,
  dbPath,
  publicUrl: Option.some(new URL("https://auto.example.test")),
});

const serving = (paths: { readonly uiRoot: string; readonly dbPath: string }) =>
  selfHostedServer({ config: config(paths.dbPath), uiRoot: paths.uiRoot }).pipe(
    Layer.provideMerge(NodeHttpServer.layerTest),
  );

const request = (method: "GET" | "POST", url: string, body?: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.make(method)(
        url,
        body === undefined ? {} : { body: HttpBody.jsonUnsafe(body) },
      ).pipe(
        HttpClientRequest.bearerToken(ADMIN),
        HttpClientRequest.setHeader("accept", "text/html,application/json"),
      ),
    );
    return { status: response.status, headers: response.headers, text: yield* response.text };
  });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

describe("self-hosted server", () => {
  it.effect("serves the API and hooks, the built UI, and the SPA fallback", () =>
    Effect.gen(function* () {
      const paths = yield* site;
      yield* Effect.gen(function* () {
        const health = yield* request("GET", apiPaths.health());
        expect(health.status).toBe(200);
        expect(yield* decode(Schema.Unknown, health.text)).toEqual({ name: "auto", status: "ok" });

        const index = yield* request("GET", "/");
        expect(index).toMatchObject({ status: 200, text: INDEX_HTML });
        const deepLink = yield* request("GET", "/runs/run_123");
        expect(deepLink).toMatchObject({ status: 200, text: INDEX_HTML });
        const asset = yield* request("GET", "/assets/app.js");
        expect(asset.status).toBe(200);
        expect(asset.headers["content-type"]).toContain("javascript");
        expect((yield* request("GET", "/assets/missing.js")).status).toBe(404);

        const unknownApi = yield* request("GET", "/api/nope");
        expect(unknownApi.status).toBe(404);
        expect((yield* decode(ErrorBody, unknownApi.text)).code).toBe("NotFound");
        const unknownHook = yield* request("POST", apiPaths.hook(`aut_${"0".repeat(26)}`), {});
        expect(unknownHook.status).toBe(404);
        expect((yield* decode(ErrorBody, unknownHook.text)).code).toBe("AutomationNotFound");

        const login = yield* request("POST", apiPaths.session(), { token: ADMIN });
        expect(login.status).toBe(200);
        expect(login.headers["set-cookie"]).toContain("Secure");
      }).pipe(Effect.provide(serving(paths)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("logs each response, except a claim or health poll that succeeded", () =>
    Effect.gen(function* () {
      const paths = yield* site;
      const logged: Array<unknown> = [];
      const responseLog = Logger.make(({ message, fiber }) => {
        const annotations = fiber.getRef(References.CurrentLogAnnotations);
        if (Array.isArray(message) && message[0] === "Sent HTTP response") {
          logged.push(annotations["http.url"]);
        }
      });
      yield* Effect.gen(function* () {
        expect((yield* request("GET", apiPaths.health())).status).toBe(200);
        expect((yield* request("POST", apiPaths.executorClaim(), {})).status).toBe(401);
        expect((yield* request("GET", apiPaths.automations())).status).toBe(200);
      }).pipe(Effect.provide(serving(paths)), Effect.provide(Logger.layer([responseLog])));
      expect(logged).toEqual([apiPaths.executorClaim(), apiPaths.automations()]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps its data in the SQLite file across restarts", () =>
    Effect.gen(function* () {
      const paths = yield* site;
      const created = yield* request("POST", apiPaths.automations(), {
        name: "hello",
        repo: "examples/hello-auto",
      }).pipe(Effect.provide(serving(paths)));
      expect(created.status).toBe(201);
      const automation = yield* decode(Automation, created.text);

      const listed = yield* request("GET", apiPaths.automations()).pipe(
        Effect.provide(serving(paths)),
      );
      expect(yield* decode(Schema.Array(Automation), listed.text)).toEqual([automation]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("lets background work finish before it closes the database", () =>
    Effect.gen(function* () {
      const paths = yield* site;
      const scope = yield* Scope.make();
      const services = yield* Layer.buildWithScope(selfHostedServices(config(paths.dbPath)), scope);
      const gate = yield* Deferred.make<void>();
      const outcome = yield* Ref.make<Exit.Exit<unknown, unknown> | undefined>(undefined);
      yield* Context.get(services, Background).run(
        Deferred.await(gate).pipe(
          Effect.andThen(
            Context.get(services, Automations).create({
              name: "late",
              repo: "examples/hello-auto",
            }),
          ),
          Effect.exit,
          Effect.flatMap((exit) => Ref.set(outcome, exit)),
        ),
      );

      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void), {
        startImmediately: true,
      });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(closing);
      expect(yield* Ref.get(outcome)).toMatchObject({ _tag: "Success" });

      const listed = yield* request("GET", apiPaths.automations()).pipe(
        Effect.provide(serving(paths)),
      );
      const names = (yield* decode(Schema.Array(Automation), listed.text)).map((each) => each.name);
      expect(names).toEqual(["late"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
