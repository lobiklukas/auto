/**
 * Answers the page's `/api/*` and `/hooks/*` requests with the real portable
 * routes from `src/api.ts`, run in the test process over in-memory stores,
 * plus a fake executor that claims queued runs and finishes them with one
 * line of output. No Worker, D1, Alchemy or Bun executor runs.
 */
import type { Page, Route } from "@playwright/test";
import { Clock, Effect, Layer, Redacted, Schedule } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { apiRoutes } from "../src/api.ts";
import { coreLive } from "../src/core/app.ts";
import { memoryInfrastructure } from "../src/core/memory/index.ts";
import { RunQueue } from "../src/core/runQueue.ts";
import { webCryptoSecretCipher } from "../src/core/secretCipher.ts";
import { TEST_SECRET_KEY } from "../src/core/testing.ts";
import type { Span } from "../src/domain/Span.ts";
import { apiAuthLayer } from "../src/http/testing.ts";
import { API_PREFIX, HOOKS_PREFIX } from "../src/routes.ts";

const WORKER_ID = "e2e-worker";

/** The trace of a small agent: a model call, and a tool call that failed. */
const agentTrace = (startMs: number): ReadonlyArray<Span> => {
  const span = (spanId: string, fields: Partial<Span>): Span => ({
    traceId: "e2e-trace",
    spanId,
    parentSpanId: "agent",
    name: spanId,
    kind: "internal",
    startMs,
    durationMs: 400,
    status: "unset",
    statusMessage: null,
    attributes: {},
    events: [],
    ...fields,
  });
  return [
    span("model", {
      name: "chat scripted-1",
      durationMs: 250,
      attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "scripted-1" },
    }),
    span("tool", {
      name: "execute_tool read_doc",
      startMs: startMs + 260,
      durationMs: 5,
      status: "error",
      statusMessage: "no such file",
      attributes: {
        "gen_ai.tool.name": "read_doc",
        "gen_ai.tool.call.arguments": '{"file":"oncall.md"}',
      },
    }),
    span("agent", { name: "invoke_agent docs", parentSpanId: null }),
  ];
};

/** Claims every queued run and finishes it at once, as a worker would whose workflow prints one line and
 * records a trace. */
const fakeExecutorPass = Effect.gen(function* () {
  const queue = yield* RunQueue;
  const now = yield* Clock.currentTimeMillis;
  const claimed = yield* queue.claim({ workerId: WORKER_ID, slots: 4 });
  yield* Effect.forEach(claimed, ({ run, automation }) =>
    queue
      .appendLogs(run.id, { workerId: WORKER_ID, attempt: run.attempt }, [
        { stream: "stdout", text: `run ${run.id} for ${automation.name}\n` },
      ])
      .pipe(
        Effect.andThen(
          queue.appendSpans(run.id, { workerId: WORKER_ID, attempt: run.attempt }, agentTrace(now)),
        ),
        Effect.andThen(
          queue.finish(run.id, {
            workerId: WORKER_ID,
            attempt: run.attempt,
            status: "succeeded",
            exitCode: 0,
            error: null,
            result: { ok: true },
          }),
        ),
      ),
  );
});

/**
 * Routes API and trigger requests for `page` to the real portable routes;
 * with `adminToken`, the API asks for it (or the session cookie).
 */
export const serveApi = async (page: Page, options: { readonly adminToken?: string } = {}) => {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      coreLive.pipe(
        Layer.provideMerge(
          memoryInfrastructure({
            cipher: webCryptoSecretCipher(Redacted.make(TEST_SECRET_KEY)).pipe(Layer.orDie),
          }),
        ),
      ),
      apiAuthLayer(options.adminToken === undefined ? {} : { admin: options.adminToken }),
    ),
  );
  const context = await runtime.context();
  const api = HttpRouter.toWebHandler(apiRoutes, { disableLogger: true });
  runtime.runFork(
    fakeExecutorPass.pipe(Effect.ignore, Effect.repeat(Schedule.spaced("200 millis"))),
  );
  page.once("close", () => {
    void api.dispose();
    void runtime.dispose();
  });

  const forward = async (route: Route) => {
    const request = route.request();
    const body = request.postData();
    const init: RequestInit = {
      method: request.method(),
      headers: request.headers(),
      ...(body === null ? {} : { body }),
    };
    const response = await api.handler(new Request(request.url(), init), context);
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  };

  await page.route(`**${API_PREFIX}/**`, forward);
  await page.route(`**${HOOKS_PREFIX}/**`, forward);
};
