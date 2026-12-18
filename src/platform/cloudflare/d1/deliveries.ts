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
  const write = (sql: string, delivery: Delivery) =>
    query
      .run(
        raw
          .prepare(sql)
          .bind(
            delivery.automationId,
            delivery.source,
            delivery.status,
            delivery.reason,
            delivery.receivedAt,
            delivery.evaluatedAt,
            JSON.stringify(delivery.headers),
            JSON.stringify(delivery.body),
            JSON.stringify(delivery.event),
            delivery.dedupeKey,
            delivery.runId,
            delivery.id,
          ),
      )
      .pipe(Effect.asVoid);

  return DeliveryStore.of({
    insert: (delivery) =>
      write(
        "INSERT INTO deliveries (automation_id, source, status, reason, received_at, evaluated_at, headers, body, event, dedupe_key, run_id, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        delivery,
      ),
    update: (delivery) =>
      write(
        "UPDATE deliveries SET automation_id = ?, source = ?, status = ?, reason = ?, received_at = ?, evaluated_at = ?, headers = ?, body = ?, event = ?, dedupe_key = ?, run_id = ? WHERE id = ?",
        delivery,
      ),
    get: (id) =>
      query
        .first(raw.prepare(`SELECT ${COLUMNS} FROM deliveries WHERE id = ?`).bind(id))
        .pipe(
          Effect.flatMap((row) =>
            row === null ? Effect.succeed(undefined) : query.decode(DeliveryRow, row),
          ),
        ),
    list: ({ automationId, status, limit }) =>
      query
        .all(
          raw
            .prepare(
              `SELECT ${COLUMNS} FROM deliveries WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 IS NULL OR status = ?2) ORDER BY received_at DESC, id DESC LIMIT ?3`,
            )
            .bind(automationId ?? null, status ?? null, limit),
        )
        .pipe(Effect.flatMap((rows) => query.decodeAll(DeliveryRow, rows))),
  });
};
