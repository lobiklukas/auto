import { Effect, Layer, Ref } from "effect";
import type { Notification } from "../../domain/Notification.ts";
import { NotificationStore } from "../stores.ts";
import { MemoryTables, type Tables } from "./tables.ts";

/** In-memory NotificationStore for tests (Ref operations cannot fail). */
export const memoryNotificationStore: Layer.Layer<NotificationStore, never, MemoryTables> =
  Layer.effect(
    NotificationStore,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const put = (current: Tables, notification: Notification): Tables => ({
        ...current,
        notifications: new Map(current.notifications).set(notification.id, notification),
      });
      return NotificationStore.of({
        record: (notification) => Ref.update(tables, (current) => put(current, notification)),
        list: ({ automationId, runId, limit }) =>
          Ref.get(tables).pipe(
            Effect.map((current) =>
              [...current.notifications.values()]
                .filter(
                  (notification) =>
                    (automationId === undefined || notification.automationId === automationId) &&
                    (runId === undefined || notification.runId === runId),
                )
                .sort((a, b) =>
                  a.attemptedAt === b.attemptedAt
                    ? b.id.localeCompare(a.id)
                    : b.attemptedAt.localeCompare(a.attemptedAt),
                )
                .slice(0, limit),
            ),
          ),
      });
    }),
  );
