import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DeliveryStore, type DeliveryStoreShape } from "../../../core/stores.ts";
import { Delivery, DeliveryStorageError } from "../../../domain/Delivery.ts";
import { type D1Client, d1Query } from "./query.ts";

const COLUMNS =
  "id, automation_id AS automationId, source, status, reason, received_at AS receivedAt, evaluated_at AS evaluatedAt, headers, body, event, dedupe_key AS dedupeKey, run_id AS runId";

/** A stored delivery; headers, body and event are JSON text. */
const DeliveryRow = Schema.Struct({
  ...Delivery.fields,
  headers: Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
  body: Schema.fromJsonString(Schema.Unknown),
  event: Schema.fromJsonString(Schema.Unknown),
});

export const makeD1DeliveryStore = (raw: D1Client): DeliveryStoreShape => {
  const query = d1Query(raw, (message) => new DeliveryStorageError({ message }));
  const write = Effect.fn("D1DeliveryStore.write")(function* (sql: string, delivery: Delivery) {
    const row = yield* query.encode(DeliveryRow, delivery);
    yield* query.run(
      raw
        .prepare(sql)
        .bind(
          row.automationId,
          row.source,
          row.status,
          row.reason,
          row.receivedAt,
          row.evaluatedAt,
          row.headers,
          row.body,
          row.event,
          row.dedupeKey,
          row.runId,
          row.id,
        ),
    );
  });

  return DeliveryStore.of({
    insert: Effect.fn("D1DeliveryStore.insert")((delivery) =>
      write(
        "INSERT INTO deliveries (automation_id, source, status, reason, received_at, evaluated_at, headers, body, event, dedupe_key, run_id, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        delivery,
      ),
    ),
    update: Effect.fn("D1DeliveryStore.update")((delivery) =>
      write(
        "UPDATE deliveries SET automation_id = ?, source = ?, status = ?, reason = ?, received_at = ?, evaluated_at = ?, headers = ?, body = ?, event = ?, dedupe_key = ?, run_id = ? WHERE id = ?",
        delivery,
      ),
    ),
    get: Effect.fn("D1DeliveryStore.get")(function* (id) {
      const row = yield* query.first(
        raw.prepare(`SELECT ${COLUMNS} FROM deliveries WHERE id = ?`).bind(id),
      );
      return row === null ? undefined : yield* query.decode(DeliveryRow, row);
    }),
    list: Effect.fn("D1DeliveryStore.list")(function* ({ automationId, status, limit }) {
      const rows = yield* query.all(
        raw
          .prepare(
            `SELECT ${COLUMNS} FROM deliveries WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 IS NULL OR status = ?2) ORDER BY received_at DESC, id DESC LIMIT ?3`,
          )
          .bind(automationId ?? null, status ?? null, limit),
      );
      return yield* query.decodeAll(DeliveryRow, rows);
    }),
  });
};
