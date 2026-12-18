/**
 * Answers the page's `/api/*` and `/hooks/*` requests with the real portable
 * routes from `src/api.ts`, run in the test process with in-memory stores and
 * a deterministic fake executor. No Worker, D1, Alchemy or Bun executor runs.
 */
import type { Page, Route } from "@playwright/test";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { apiRoutes } from "../src/api.ts";
import { appLive, memoryInfrastructure } from "../src/core/app.ts";
import { Executor } from "../src/core/executor.ts";
import { API_PREFIX, HOOKS_PREFIX } from "../src/routes.ts";

const fakeExecutor = Layer.succeed(Executor, {
  run: (input) =>
    Effect.succeed({
      status: "succeeded",
      exitCode: 0,
      stdout: `run ${input.runId} for ${input.automation.name}\n`,
      stderr: "",
      error: null,
    }),
});

const HandlerLive = apiRoutes.pipe(Layer.provideMerge(appLive(memoryInfrastructure(fakeExecutor))));

/** Routes API and trigger requests for `page` to the real portable routes. */
export const serveApi = async (page: Page) => {
  const api = HttpRouter.toWebHandler(HandlerLive, { disableLogger: true });
  page.once("close", () => void api.dispose());

  const forward = async (route: Route) => {
    const request = route.request();
    const body = request.postData();
    const init: RequestInit = {
      method: request.method(),
      headers: request.headers(),
      ...(body === null ? {} : { body }),
    };
    const response = await api.handler(new Request(request.url(), init));
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  };

  await page.route(`**${API_PREFIX}/**`, forward);
  await page.route(`**${HOOKS_PREFIX}/**`, forward);
};
