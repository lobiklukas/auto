import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { ApiClient, type FetchLike } from "@/api";
import { Automation } from "../domain/Automation.ts";
import { Run } from "../domain/Run.ts";

const automationJson = {
  id: "aut_00000000000000000000000000",
  name: "Nightly build",
  repo: "/repos/nightly",
  autoDir: ".auto",
  env: [{ key: "NODE_ENV", value: "production" }],
  createdAt: "2026-01-01T00:00:00.000Z",
};

const runJson = {
  id: "run_00000000000000000000000000",
  automationId: automationJson.id,
  status: "succeeded",
  event: { name: "auto" },
  stdout: "hello from workflow",
  stderr: "",
  exitCode: 0,
  error: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.250Z",
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("ApiClient", () => {
  it.effect("decodes the automations list", () => {
    const requests: Array<string> = [];
    const fakeFetch: FetchLike = async (input) => {
      requests.push(input);
      return jsonResponse([automationJson]);
    };
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const automations = yield* client.listAutomations();
      assert.deepStrictEqual(automations, [Schema.decodeUnknownSync(Automation)(automationJson)]);
      assert.deepStrictEqual(requests, ["/api/automations"]);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fakeFetch)));
  });

  it.effect("posts a new automation and decodes the result", () => {
    let method: string | undefined;
    let path: string | undefined;
    let sentBody: unknown;
    const fakeFetch: FetchLike = async (input, init) => {
      path = input;
      method = init?.method;
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      sentBody = body;
      return jsonResponse(automationJson, 201);
    };
    const input = { name: "Nightly build", repo: "/repos/nightly", autoDir: ".auto", env: [] };
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const automation = yield* client.createAutomation(input);
      assert.deepStrictEqual(automation, Schema.decodeUnknownSync(Automation)(automationJson));
      assert.strictEqual(method, "POST");
      assert.strictEqual(path, "/api/automations");
      assert.deepStrictEqual(sentBody, input);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fakeFetch)));
  });

  it.effect("turns an API error body into an ApiError", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const result = yield* Effect.result(
        client.createAutomation({ name: "", repo: "/repos/nightly" }),
      );
      assert.strictEqual(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.strictEqual(result.failure.message, "invalid automation: name is required");
      }
    }).pipe(
      Effect.provide(
        ApiClient.layerWithFetch(async () =>
          jsonResponse({ error: "invalid automation: name is required" }, 400),
        ),
      ),
    ),
  );

  it.effect("requests filtered runs, a run detail and triggers the hook", () => {
    const requests: Array<{ path: string; method: string | undefined; body: unknown }> = [];
    const fakeFetch: FetchLike = async (input, init) => {
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      requests.push({ path: input, method: init?.method, body });
      if (input.startsWith("/api/runs?")) return jsonResponse([runJson]);
      if (input.startsWith("/api/runs/")) return jsonResponse(runJson);
      return jsonResponse(runJson);
    };
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const run = Schema.decodeUnknownSync(Run)(runJson);
      const automationId = Schema.decodeUnknownSync(Automation)(automationJson).id;

      const runs = yield* client.listRuns(automationId);
      assert.deepStrictEqual(runs, [run]);
      const detail = yield* client.getRun(run.id);
      assert.deepStrictEqual(detail, run);
      const triggered = yield* client.trigger(automationId, { name: "auto" });
      assert.deepStrictEqual(triggered, run);

      assert.deepStrictEqual(requests, [
        { path: `/api/runs?automationId=${automationId}`, method: undefined, body: undefined },
        { path: `/api/runs/${run.id}`, method: undefined, body: undefined },
        {
          path: `/hooks/${automationId}`,
          method: "POST",
          body: { name: "auto" },
        },
      ]);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fakeFetch)));
  });

  it.effect("rejects a malformed response with a decoding error", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const result = yield* Effect.result(client.listAutomations());
      assert.strictEqual(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.match(result.failure.message, /unexpected response/);
      }
    }).pipe(Effect.provide(ApiClient.layerWithFetch(async () => jsonResponse([{ id: 1 }])))),
  );
});
