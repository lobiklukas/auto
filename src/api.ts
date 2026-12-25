/**
 * The portable HTTP API: every route of the contract, split by resource under
 * `src/http/`. The same routes answer on a Cloudflare Worker and inside tests;
 * the platform provides the core services, `ApiAuth` and `SignIn`.
 */
import * as HttpRouter from "effect/http/HttpRouter";
import { Layer } from "effect";
import { automationRoutes } from "./http/automations.ts";
import { deliveryRoutes } from "./http/deliveries.ts";
import { executorRoutes } from "./http/executor.ts";
import { notificationRoutes } from "./http/notifications.ts";
import { errorJson } from "./http/respond.ts";
import { runRoutes } from "./http/runs.ts";
import { scheduleRoutes } from "./http/schedule.ts";
import { secretRoutes } from "./http/secrets.ts";
import { sessionRoutes } from "./http/session.ts";
import { teamRoutes } from "./http/team.ts";

const notFound = HttpRouter.add("*", "*", errorJson(404, "NotFound", "not found"));

export const apiRoutes = Layer.mergeAll(
  sessionRoutes,
  teamRoutes,
  automationRoutes,
  secretRoutes,
  runRoutes,
  deliveryRoutes,
  notificationRoutes,
  scheduleRoutes,
  executorRoutes,
  notFound,
);
