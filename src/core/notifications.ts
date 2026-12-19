/** Reads the recorded run notification attempts, newest first. */
import { Context, Effect, Layer } from "effect";
import type { AutomationId, RunId } from "../domain/Ids.ts";
import {
  DEFAULT_NOTIFICATION_LIST_LIMIT,
  type Notification,
  type NotificationStorageError,
} from "../domain/Notification.ts";
import { NotificationStore } from "./stores.ts";

export type NotificationListInput = {
  readonly automationId?: AutomationId | undefined;
  readonly runId?: RunId | undefined;
  /** A `NotificationListLimit`; default `DEFAULT_NOTIFICATION_LIST_LIMIT`. */
  readonly limit?: number | undefined;
};

export type NotificationsShape = {
  readonly list: (
    input: NotificationListInput,
  ) => Effect.Effect<ReadonlyArray<Notification>, NotificationStorageError>;
};

export class Notifications extends Context.Service<Notifications, NotificationsShape>()(
  "auto/Notifications",
) {}

const make = Effect.gen(function* () {
  const store = yield* NotificationStore;

  const list = Effect.fn("Notifications.list")(function* (input: NotificationListInput) {
    return yield* store.list({
      automationId: input.automationId,
      runId: input.runId,
      limit: input.limit ?? DEFAULT_NOTIFICATION_LIST_LIMIT,
    });
  });

  return Notifications.of({ list });
});

export const NotificationsLive = Layer.effect(Notifications, make);
