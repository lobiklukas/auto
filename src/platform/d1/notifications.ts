import { Effect } from "effect";
import { NotificationStore, type NotificationStoreShape } from "../../core/stores.ts";
import { Notification, NotificationStorageError } from "../../domain/Notification.ts";
import { type D1Client, d1Query } from "./query.ts";

const COLUMNS =
  "id, automation_id AS automationId, run_id AS runId, secret, status, reason, attempted_at AS attemptedAt";

export const makeD1NotificationStore = (raw: D1Client): NotificationStoreShape => {
  const query = d1Query(raw, (message) => new NotificationStorageError({ message }));
  return NotificationStore.of({
    record: Effect.fn("D1NotificationStore.record")(function* (notification) {
      const row = yield* query.encode(Notification, notification);
      yield* query.run(
        raw
          .prepare(
            "INSERT INTO notifications (id, automation_id, run_id, secret, status, reason, attempted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            row.id,
            row.automationId,
            row.runId,
            row.secret,
            row.status,
            row.reason,
            row.attemptedAt,
          ),
      );
    }),
    list: Effect.fn("D1NotificationStore.list")(function* ({ automationId, runId, limit }) {
      const rows = yield* query.all(
        raw
          .prepare(
            `SELECT ${COLUMNS} FROM notifications WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 IS NULL OR run_id = ?2) ORDER BY attempted_at DESC, id DESC LIMIT ?3`,
          )
          .bind(automationId ?? null, runId ?? null, limit),
      );
      return yield* query.decodeAll(Notification, rows);
    }),
  });
};
