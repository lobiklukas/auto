import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { ApiClient, type FetchLike } from "@/api";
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

/** A fetch that records requests and answers each with `answer(path)`. */
const recordingFetch = (answer: (path: string, method: string | undefined) => Response) => {
  const requests: Array<Request> = [];
  const fetch: FetchLike = async (input, init) => {
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    requests.push({ path: input, method: init?.method, body });
    return answer(input, init?.method);
  };
  return { fetch, requests };
};

describe("ApiClient", () => {
  it.effect("decodes the automations list", () => {
    const { fetch, requests } = recordingFetch(() => jsonResponse([automationJson]));
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      assert.deepStrictEqual(yield* client.listAutomations(), [testAutomation()]);
      assert.deepStrictEqual(
        requests.map((request) => request.path),
        ["/api/automations"],
      );
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fetch)));
  });

  it.effect("posts a new automation and decodes the result", () => {
    const { fetch, requests } = recordingFetch(() => jsonResponse(automationJson, 201));
    const input = { name: "Nightly build", repo: "/repos/nightly", concurrency: 2, env: [] };
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      assert.deepStrictEqual(yield* client.createAutomation(input), testAutomation());
      assert.deepStrictEqual(requests, [{ path: "/api/automations", method: "POST", body: input }]);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fetch)));
  });

  it.effect("turns an API error body into an ApiError", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const error = yield* Effect.flip(client.createAutomation({ name: "", repo: "/r" }));
      assert.strictEqual(error.message, "name is required");
    }).pipe(
      Effect.provide(
        ApiClient.layerWithFetch(async () =>
          jsonResponse({ error: "name is required", code: "InvalidAutomation" }, 400),
        ),
      ),
    ),
  );

  it.effect("reads runs, a run's logs after a seq, and cancels and retries runs", () => {
    const run = testRun({ status: "running" });
    const retried = testRun({ id: "run_00000000000000000000000001", status: "queued" });
    const page = { chunks: [testLogChunk(4, "hello\n")], lastSeq: 4, done: false };
    const { fetch, requests } = recordingFetch((path) => {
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
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fetch)));
  });

  it.effect("fires the hook and decodes the delivery with its queued run", () => {
    const run = testRun({ status: "queued" });
    const answer = { delivery: testDelivery(run), run };
    const { fetch, requests } = recordingFetch(() => jsonResponse(answer, 202));
    return Effect.gen(function* () {
      const client = yield* ApiClient;
      const automationId = testAutomation().id;
      assert.deepStrictEqual(yield* client.trigger(automationId, { name: "auto" }), answer);
      assert.deepStrictEqual(requests, [
        { path: `/hooks/${automationId}`, method: "POST", body: { name: "auto" } },
      ]);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(fetch)));
  });

  it.effect("rejects a malformed response with a decoding error", () =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const error = yield* Effect.flip(client.listAutomations());
      assert.match(error.message, /unexpected response/);
    }).pipe(Effect.provide(ApiClient.layerWithFetch(async () => jsonResponse([{ id: 1 }])))),
  );
});
