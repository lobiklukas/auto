/**
 * Answers the page's `/api/*` and `/hooks/*` requests with the real portable
 * routes from `src/api.ts`, run in the test process over in-memory stores,
 * plus a fake executor that claims queued runs and finishes them with one
 * line of output. No Worker, D1, Alchemy or Bun executor runs.
 */
import type { Page, Route } from "@playwright/test";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schedule from "effect/Schedule";
import { apiRoutes } from "../src/api.ts";
import { coreLive } from "../src/core/app.ts";
import { memoryInfrastructure } from "../src/core/memory/index.ts";
import { RunQueue } from "../src/core/runQueue.ts";
import { webCryptoSecretCipher } from "../src/core/secretCipher.ts";
import { apiAuthLayer } from "../src/http/testing.ts";
import { API_PREFIX, HOOKS_PREFIX } from "../src/routes.ts";

const WORKER_ID = "e2e-worker";
const SECRET_KEY = Base64.encode(new Uint8Array(32).fill(7));

/** Claims every queued run and finishes it at once, as a worker that prints one line would. */
const fakeExecutorPass = Effect.gen(function* () {
  const queue = yield* RunQueue;
  const claimed = yield* queue.claim({ workerId: WORKER_ID, slots: 4 });
  yield* Effect.forEach(claimed, ({ run, automation }) =>
    queue
      .appendLogs(run.id, { workerId: WORKER_ID, attempt: run.attempt }, [
        { stream: "stdout", text: `run ${run.id} for ${automation.name}\n` },
      ])
      .pipe(
        Effect.andThen(
          queue.finish(run.id, {
            workerId: WORKER_ID,
            attempt: run.attempt,
            status: "succeeded",
            exitCode: 0,
            error: null,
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
            cipher: webCryptoSecretCipher(Redacted.make(SECRET_KEY)).pipe(Layer.orDie),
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
