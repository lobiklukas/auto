import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { TestClock } from "effect/testing";
import {
  automationJson,
  testAutomation,
  testDelivery,
  testLogChunk,
  testRun,
} from "../domain/testing.ts";
import { AutoClient, AutoClientError, isTransient, REQUEST_TIMEOUT } from "./AutoClient.ts";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type Recorded = {
  readonly path: string;
  readonly method: string | undefined;
  readonly headers: Headers;
  readonly body: string | undefined;
};

const bodyText = (body: RequestInit["body"]): string | undefined => {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return typeof body === "string" ? body : undefined;
};

/**
 * `AutoClient`'s fetch-based client against `http://auto.test`, with `answer`
 * in place of `fetch`; it records every request.
 */
const recordingClient = (
  answer: (path: string, method: string | undefined) => Response | Promise<Response>,
  options: { readonly token?: Redacted.Redacted<string> } = {},
) => {
  const requests: Array<Recorded> = [];
  const fetch: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const path = `${url.pathname}${url.search}`;
      requests.push({
        path,
        method: init?.method,
        headers: new Headers(init?.headers),
        body: bodyText(init?.body),
      });
      return answer(path, init?.method);
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const layer = AutoClient.layerNoDeps({ baseUrl: "http://auto.test", ...options }).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
  return { layer, requests };
};

const jsonBody = (request: Recorded | undefined): unknown =>
  request?.body === undefined ? undefined : JSON.parse(request.body);

describe("AutoClient", () => {
  it.effect("decodes the automations list and sends the bearer token", () => {
    const { layer, requests } = recordingClient(() => jsonResponse([automationJson]), {
      token: Redacted.make("admin-token"),
    });
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      assert.deepStrictEqual(yield* client.listAutomations(), [testAutomation()]);
      assert.deepStrictEqual(
        requests.map((request) => [request.path, request.headers.get("authorization")]),
        [["/api/automations", "Bearer admin-token"]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("posts a new automation and decodes the result", () => {
    const { layer, requests } = recordingClient(() => jsonResponse(automationJson, 201));
    const input = { name: "Nightly build", repo: "/repos/nightly", concurrency: 2, env: [] };
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      assert.deepStrictEqual(yield* client.createAutomation(input), testAutomation());
      assert.deepStrictEqual(
        requests.map((request) => [request.method, request.path, jsonBody(request)]),
        [["POST", "/api/automations", input]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("runs an automation manually with its event and dedupe key", () => {
    const run = testRun({ status: "queued" });
    const response = { delivery: testDelivery(run), run };
    const { layer, requests } = recordingClient(() => jsonResponse(response, 201));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const input = { event: { issue: "PAT-CM-C" }, dedupeKey: "sentry:1" };
      const answered = yield* client.runAutomation(testAutomation().id, input);
      assert.deepStrictEqual(answered.run, run);
      assert.deepStrictEqual(
        requests.map((request) => [request.method, request.path, jsonBody(request)]),
        [["POST", `/api/automations/${testAutomation().id}/runs`, input]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("logs in with the admin token in the body, and logs out", () => {
    const { layer, requests } = recordingClient(() => jsonResponse({ ok: true }));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      yield* client.login(Redacted.make("admin-token"));
      yield* client.logout();
      assert.deepStrictEqual(
        requests.map((request) => [request.method, request.path, jsonBody(request)]),
        [
          ["POST", "/api/session", { token: "admin-token" }],
          ["DELETE", "/api/session", undefined],
        ],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("turns an API error body into an AutoClientError with its status and code", () => {
    const { layer } = recordingClient(() =>
      jsonResponse({ error: "unknown secret NOPE", code: "InvalidAutomation" }, 400),
    );
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const error = yield* Effect.flip(
        client.createAutomation({ name: "n", repo: "/r", secrets: [{ secret: "NOPE" }] }),
      );
      assert.deepStrictEqual(
        [error.message, error.status, error.code],
        ["unknown secret NOPE", 400, "InvalidAutomation"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("rejects an input its schema does not encode without calling the API", () => {
    const { layer, requests } = recordingClient(() => jsonResponse(automationJson, 201));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const error = yield* Effect.flip(client.createAutomation({ name: "", repo: "/r" }));
      assert.match(error.message, /^invalid request: name is required/);
      assert.strictEqual(error.code, "InvalidRequest");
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
      const client = yield* AutoClient;
      const automationId = testAutomation().id;
      assert.deepStrictEqual(yield* client.listRuns({ automationId }), [run]);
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

  it.effect("fires the hook with the raw body and headers, and decodes the answer", () => {
    const run = testRun({ status: "queued" });
    const answer = { delivery: testDelivery(run), run };
    const { layer, requests } = recordingClient(() => jsonResponse(answer, 202));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const automationId = testAutomation().id;
      const body = '{ "name": "auto" }';
      const response = yield* client.trigger(automationId, {
        body,
        headers: { "sentry-hook-resource": "issue" },
      });
      assert.deepStrictEqual(response, answer);
      const [request] = requests;
      assert.deepStrictEqual(
        [
          request?.method,
          request?.path,
          request?.body,
          request?.headers.get("sentry-hook-resource"),
        ],
        ["POST", `/hooks/${automationId}`, body, "issue"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails a call the API never answers once the request timeout passes", () => {
    const { layer } = recordingClient(() => new Promise<Response>(() => {}));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const fiber = yield* client.listAutomations().pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(REQUEST_TIMEOUT);
      const error = yield* Fiber.join(fiber);
      assert.deepStrictEqual(
        [error.message, error.status, error.code],
        ["no response within 15s", null, "Timeout"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("rejects a malformed response with a decoding error", () => {
    const { layer } = recordingClient(() => jsonResponse([{ id: 1 }]));
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const error = yield* Effect.flip(client.listAutomations());
      assert.match(error.message, /unexpected response/);
      assert.deepStrictEqual([error.status, error.code], [null, "UnexpectedResponse"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports an unreachable server without a status", () => {
    const { layer } = recordingClient(() => {
      throw new TypeError("connection refused");
    });
    return Effect.gen(function* () {
      const client = yield* AutoClient;
      const error = yield* Effect.flip(client.listSecrets());
      assert.deepStrictEqual([error.status, error.code], [null, "Unreachable"]);
    }).pipe(Effect.provide(layer));
  });

  it("isTransient: no answer, a timeout or a 5xx, not a refusal or a bad body", () => {
    const error = (status: number | null, code: string) =>
      new AutoClientError({ message: "", status, code });
    assert.deepStrictEqual(
      [
        error(null, "Unreachable"),
        error(null, "Timeout"),
        error(503, "UnexpectedResponse"),
        error(409, "Conflict"),
        error(null, "UnexpectedResponse"),
        error(null, "InvalidRequest"),
      ].map(isTransient),
      [true, true, true, false, false, false],
    );
  });
});
