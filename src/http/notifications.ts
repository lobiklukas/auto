/** Notification routes: the run notifications that were attempted, newest first. */
import { Effect, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { Notifications } from "../core/notifications.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { Notification, NotificationListLimit } from "../domain/Notification.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json } from "./respond.ts";

const NotificationList = Schema.Array(Notification);

const ListQuery = Schema.Struct({
  automationId: Schema.optional(AutomationId),
  runId: Schema.optional(RunId),
  limit: Schema.optional(Schema.NumberFromString.pipe(Schema.decodeTo(NotificationListLimit))),
});

const list = adminRoute(
  "GET",
  PATTERNS.notifications,
  Effect.gen(function* () {
    const query = yield* HttpRouter.schemaParams(ListQuery);
    const notifications = yield* Notifications;
    return yield* json(NotificationList, yield* notifications.list(query));
  }),
);

export const notificationRoutes = list;
