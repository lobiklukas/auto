import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { TestClock } from "effect/testing";
import { ApiClient, REQUEST_TIMEOUT } from "@/api";
import { automationJson, testAutomation, testDelivery, testLogChunk, testRun } from "./testing.ts";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type Request = {
  readonly path: string;
  readonly method: string | undefined;
  readonly body: unknown;
};

/**
 * `ApiClient.layer`'s fetch-based client with `answer` in place of `fetch`. The
 * browser resolves the API paths against the page; here they resolve against
 * a test origin.
 */
const clientWithFetch = (
  answer: (path: string, init: RequestInit | undefined) => Response | Promise<Response>,
) => {
  const fetch: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return answer(`${url.pathname}${url.search}`, init);
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const http = Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return client.pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("http://auto.test")));
    }),
  );
  return ApiClient.layerNoDeps.pipe(
    Layer.provide(http),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
};

/** A client that records requests and answers each with `answer(path, method)`. */
const recordingClient = (answer: (path: string, method: string | undefined) => Response) => {
  const requests: Array<Request> = [];
  const layer = clientWithFetch((path, init) => {
    const body: unknown =
      init?.body instanceof Uint8Array
        ? JSON.parse(new TextDecoder().decode(init.body))
        : undefined;
    requests.push({ path, method: init?.method, body });
    return answer(path, init?.method);
  });
  return { layer, requests };
};

describe("ApiClient", () => {
  it.effect("decodes the automations list", () => {
    const { layer, requests } = recordingClient(() => jsonResponse([automationJson]));
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      assert.deepStrictEqual(yield* client.listAutomations(), [testAutomation()]);
      assert.deepStrictEqual(
        requests.map((request) => request.path),
        ["/api/automations"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("posts a new automation and decodes the result", () => {
    const { layer, requests } = recordingClient(() => jsonResponse(automationJson, 201));
    const input = { name: "Nightly build", repo: "/repos/nightly", concurrency: 2, env: [] };
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      assert.deepStrictEqual(yield* client.createAutomation(input), testAutomation());
      assert.deepStrictEqual(requests, [{ path: "/api/automations", method: "POST", body: input }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("turns an API error body into an ApiError", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const error = yield* Effect.flip(
        client.createAutomation({ name: "n", repo: "/r", secrets: [{ secret: "NOPE" }] }),
      );
      assert.strictEqual(error.message, "unknown secret NOPE");
    }).pipe(
      Effect.provide(
        clientWithFetch(() =>
          jsonResponse({ error: "unknown secret NOPE", code: "InvalidAutomation" }, 400),
        ),
      ),
    ),
  );

  it.effect("rejects an input its schema does not encode without calling the API", () => {
    const { layer, requests } = recordingClient(() => jsonResponse(automationJson, 201));
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const error = yield* Effect.flip(client.createAutomation({ name: "", repo: "/r" }));
      assert.match(error.message, /^invalid request: name is required/);
      assert.deepStrictEqual(requests, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads runs, a run's logs after a seq, and cancels and retries runs", () => {
    const run = testRun({ status: "running" });
    const retried = testRun({ id: "run_00000000000000000000000001", status: "queued" });
    const page = { chunks: [testLogChunk(4, "hello\n")], lastSeq: 4, done: false };
    const { layer, requests } = recordingClient((path) => {
      if (path === "/api/runs" || path.startsWith("/api/runs?")) return jsonResponse([run]);
      if (path.includes("/logs")) return jsonResponse(page);
      if (path.endsWith("/retry")) return jsonResponse(retried, 201);
      return jsonResponse(run);
    });
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const automationId = testAutomation().id;
      assert.deepStrictEqual(yield* client.listRuns(automationId), [run]);
      assert.deepStrictEqual(yield* client.listRuns(), [run]);
      assert.deepStrictEqual(yield* client.getRun(run.id), run);
      assert.deepStrictEqual(yield* client.getRunLogs(run.id, 3), page);
      assert.deepStrictEqual(yield* client.cancelRun(run.id), run);
      assert.deepStrictEqual(yield* client.retryRun(run.id), retried);
      assert.deepStrictEqual(
        requests.map((request) => `${request.method ?? "GET"} ${request.path}`),
        [
          `GET /api/runs?automationId=${automationId}`,
          "GET /api/runs",
          `GET /api/runs/${run.id}`,
          `GET /api/runs/${run.id}/logs?after=3`,
          `POST /api/runs/${run.id}/cancel`,
          `POST /api/runs/${run.id}/retry`,
        ],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("fires the hook and decodes the delivery with its queued run", () => {
    const run = testRun({ status: "queued" });
    const answer = { delivery: testDelivery(run), run };
    const { layer, requests } = recordingClient(() => jsonResponse(answer, 202));
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const automationId = testAutomation().id;
      assert.deepStrictEqual(yield* client.trigger(automationId, { name: "auto" }), answer);
      assert.deepStrictEqual(requests, [
        { path: `/hooks/${automationId}`, method: "POST", body: { name: "auto" } },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails a call the API never answers once the request timeout passes", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const fiber = yield* client.listAutomations().pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(REQUEST_TIMEOUT);
      const error = yield* Fiber.join(fiber);
      assert.strictEqual(error.message, "no response within 15s");
    }).pipe(Effect.provide(clientWithFetch(() => new Promise<Response>(() => {})))),
  );

  it.effect("rejects a malformed response with a decoding error", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const error = yield* Effect.flip(client.listAutomations());
      assert.match(error.message, /unexpected response/);
    }).pipe(Effect.provide(clientWithFetch(() => jsonResponse([{ id: 1 }])))),
  );
});
