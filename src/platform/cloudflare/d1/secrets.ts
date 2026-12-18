import * as Effect from "effect/Effect";
import { SecretStore, type SecretStoreShape, StoredSecret } from "../../../core/stores.ts";
import { SecretStorageError } from "../../../domain/Secret.ts";
import { type D1Client, d1Query, placeholders } from "./query.ts";

const COLUMNS =
  "id, name, description, ciphertext, iv, created_at AS createdAt, updated_at AS updatedAt, last_used_at AS lastUsedAt";

export const makeD1SecretStore = (raw: D1Client): SecretStoreShape => {
  const query = d1Query(raw, (message) => new SecretStorageError({ message }));
  const decodeAll = (rows: ReadonlyArray<unknown>) => query.decodeAll(StoredSecret, rows);

  return SecretStore.of({
    insert: Effect.fn("D1SecretStore.insert")(function* (secret) {
      const changes = yield* query.run(
        raw
          .prepare(
            "INSERT INTO secrets (id, name, description, ciphertext, iv, created_at, updated_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING",
          )
          .bind(
            secret.id,
            secret.name,
            secret.description,
            secret.ciphertext,
            secret.iv,
            secret.createdAt,
            secret.updatedAt,
            secret.lastUsedAt,
          ),
      );
      return changes > 0;
    }),
    update: Effect.fn("D1SecretStore.update")(function* (change) {
      const changes = yield* query.run(
        raw
          .prepare(
            "UPDATE secrets SET description = ?, ciphertext = ?, iv = ?, updated_at = ? WHERE id = ?",
          )
          .bind(change.description, change.ciphertext, change.iv, change.updatedAt, change.id),
      );
      return changes > 0;
    }),
    list: Effect.fn("D1SecretStore.list")(function* () {
      return yield* decodeAll(
        yield* query.all(raw.prepare(`SELECT ${COLUMNS} FROM secrets ORDER BY name`)),
      );
    }),
    get: Effect.fn("D1SecretStore.get")(function* (id) {
      const row = yield* query.first(
        raw.prepare(`SELECT ${COLUMNS} FROM secrets WHERE id = ?`).bind(id),
      );
      return row === null ? undefined : yield* query.decode(StoredSecret, row);
    }),
    getByNames: Effect.fn("D1SecretStore.getByNames")(function* (names) {
      if (names.length === 0) return [];
      return yield* decodeAll(
        yield* query.all(
          raw
            .prepare(`SELECT ${COLUMNS} FROM secrets WHERE name IN (${placeholders(names.length)})`)
            .bind(...names),
        ),
      );
    }),
    remove: Effect.fn("D1SecretStore.remove")(function* (id) {
      yield* query.run(raw.prepare("DELETE FROM secrets WHERE id = ?").bind(id));
    }),
    markUsed: Effect.fn("D1SecretStore.markUsed")(function* (names, at) {
      if (names.length === 0) return;
      yield* query.run(
        raw
          .prepare(
            `UPDATE secrets SET last_used_at = ? WHERE name IN (${placeholders(names.length)})`,
          )
          .bind(at, ...names),
      );
    }),
  });
};
