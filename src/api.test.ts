import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { apiRoutes } from "./api.ts";
import { appLive, memoryInfrastructure } from "./core/app.ts";
import { Executor } from "./core/executor.ts";
import { Automation } from "./domain/Automation.ts";
import { Run } from "./domain/Run.ts";

type Handler = (request: Request) => Promise<Response>;

const Health = Schema.Struct({ name: Schema.String, status: Schema.String });
const ErrorBody = Schema.Struct({ error: Schema.String });
const OkBody = Schema.Struct({ ok: Schema.Literal(true) });
const AutomationList = Schema.Array(Automation);
const RunList = Schema.Array(Run);

const FakeExecutor = Layer.succeed(Executor, {
  run: (input) =>
    Effect.succeed({
      status: "succeeded",
      exitCode: 0,
      stdout: `hi ${input.runId}`,
      stderr: "",
      error: null,
    }),
});

const HandlerLive = apiRoutes.pipe(Layer.provideMerge(appLive(memoryInfrastructure(FakeExecutor))));

const acquireHandler = Effect.gen(function* () {
  const web = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(HandlerLive, { disableLogger: true })),
    (web) => Effect.promise(() => web.dispose()),
  );
  yield* Effect.promise(() => web.ready());
  return web;
});

const request = (method: string, path: string, body?: unknown): Request =>
  body === undefined
    ? new Request(`http://auto.test${path}`, { method })
    : new Request(`http://auto.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

const rawRequest = (method: string, path: string, body: string): Request =>
  new Request(`http://auto.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body,
  });

const send = (handler: Handler, req: Request) => Effect.promise(() => handler(req));

const decodeJson = <S extends Schema.ConstraintDecoder<unknown>>(
  response: Response,
  schema: S,
): Effect.Effect<S["Type"]> =>
  Effect.promise(async () => {
    const body: unknown = await response.json();
    return Schema.decodeUnknownSync(schema)(body);
  });

const createAutomation = (handler: Handler, input: unknown) =>
  Effect.gen(function* () {
    const response = yield* send(handler, request("POST", "/api/automations", input));
    expect(response.status).toBe(201);
    return yield* decodeJson(response, Automation);
  });

const unknownId = (prefix: "aut_" | "run_") => `${prefix}${"0".repeat(26)}`;

describe("auto API", () => {
  it.effect("GET /api/health returns ok with no-store and nosniff headers", () =>
    Effect.gen(function* () {
      const web = yield* acquireHandler;
      const handler: Handler = web.handler;
      const response = yield* send(handler, request("GET", "/api/health"));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const health = yield* decodeJson(response, Health);
      expect(health).toEqual({ name: "auto", status: "ok" });
    }),
  );

  it.effect("creates, lists and deletes automations, and rejects invalid input", () =>
    Effect.gen(function* () {
      const web = yield* acquireHandler;
      const handler: Handler = web.handler;

      const created = yield* createAutomation(handler, {
        name: "hello",
        repo: "examples/hello-auto",
        autoDir: ".auto",
        env: [{ key: "GREETING", value: "hola" }],
      });
      expect(created.id).toMatch(/^aut_[0-9abcdefghjkmnpqrstvwxyz]{26}$/);
      expect(created.name).toBe("hello");
      expect(created.repo).toBe("examples/hello-auto");
      expect(created.autoDir).toBe(".auto");
      expect(created.env).toEqual([{ key: "GREETING", value: "hola" }]);

      const listResponse = yield* send(handler, request("GET", "/api/automations"));
      expect(listResponse.status).toBe(200);
      const listed = yield* decodeJson(listResponse, AutomationList);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(created.id);

      const invalidInputs: ReadonlyArray<unknown> = [
        { repo: "examples/hello-auto" },
        { name: "x", repo: "   " },
        {
          name: "x",
          repo: "examples/hello-auto",
          env: [
            { key: "SAME", value: "one" },
            { key: "SAME", value: "two" },
          ],
        },
        { name: "x", repo: "examples/hello-auto", autoDir: ".." },
      ];
      for (const input of invalidInputs) {
        const response = yield* send(handler, request("POST", "/api/automations", input));
        expect(response.status).toBe(400);
      }

      const invalidJson = yield* send(handler, rawRequest("POST", "/api/automations", "{not-json"));
      expect(invalidJson.status).toBe(400);

      const deleteResponse = yield* send(
        handler,
        request("DELETE", `/api/automations/${created.id}`),
      );
      expect(deleteResponse.status).toBe(200);
      expect(yield* decodeJson(deleteResponse, OkBody)).toEqual({ ok: true });

      const afterDelete = yield* send(handler, request("GET", "/api/automations"));
      expect(yield* decodeJson(afterDelete, AutomationList)).toEqual([]);

      const missing = yield* send(
        handler,
        request("DELETE", `/api/automations/${unknownId("aut_")}`),
      );
      expect(missing.status).toBe(404);
      expect((yield* decodeJson(missing, ErrorBody)).error).toContain("automation not found");

      const invalidId = yield* send(handler, request("DELETE", "/api/automations/not-an-id"));
      expect(invalidId.status).toBe(400);
    }),
  );

  it.effect("POST /hooks/:id runs the executor and records listable, gettable runs", () =>
    Effect.gen(function* () {
      const web = yield* acquireHandler;
      const handler: Handler = web.handler;

      const created = yield* createAutomation(handler, {
        name: "hello",
        repo: "examples/hello-auto",
      });

      const triggerResponse = yield* send(
        handler,
        request("POST", `/hooks/${created.id}`, { name: "auto" }),
      );
      expect(triggerResponse.status).toBe(200);
      const run = yield* decodeJson(triggerResponse, Run);
      expect(run.status).toBe("succeeded");
      expect(run.exitCode).toBe(0);
      expect(run.error).toBeNull();
      expect(run.stdout).toContain(run.id);
      expect(run.stdout).toBe(`hi ${run.id}`);
      expect(run.event).toEqual({ name: "auto" });

      const listResponse = yield* send(
        handler,
        request("GET", `/api/runs?automationId=${created.id}`),
      );
      expect(listResponse.status).toBe(200);
      const listed = yield* decodeJson(listResponse, RunList);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(run.id);

      const getResponse = yield* send(handler, request("GET", `/api/runs/${run.id}`));
      expect(getResponse.status).toBe(200);
      expect(yield* decodeJson(getResponse, Run)).toEqual(run);

      const missingRun = yield* send(handler, request("GET", `/api/runs/${unknownId("run_")}`));
      expect(missingRun.status).toBe(404);
      expect((yield* decodeJson(missingRun, ErrorBody)).error).toContain("run not found");

      const missingAutomation = yield* send(
        handler,
        request("POST", `/hooks/${unknownId("aut_")}`, { name: "auto" }),
      );
      expect(missingAutomation.status).toBe(404);
      expect((yield* decodeJson(missingAutomation, ErrorBody)).error).toContain(
        "automation not found",
      );

      const invalidJson = yield* send(
        handler,
        rawRequest("POST", `/hooks/${created.id}`, "{not-json"),
      );
      expect(invalidJson.status).toBe(400);
    }),
  );

  it.effect("unknown routes return 404", () =>
    Effect.gen(function* () {
      const web = yield* acquireHandler;
      const handler: Handler = web.handler;
      const response = yield* send(handler, request("GET", "/api/nope"));
      expect(response.status).toBe(404);
      expect(yield* decodeJson(response, ErrorBody)).toEqual({ error: "not found" });
    }),
  );
});
