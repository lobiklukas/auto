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
    insert: (secret) =>
      query
        .run(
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
        )
        .pipe(Effect.map((changes) => changes > 0)),
    update: (secret) =>
      query
        .run(
          raw
            .prepare(
              "UPDATE secrets SET description = ?, ciphertext = ?, iv = ?, updated_at = ?, last_used_at = ? WHERE id = ?",
            )
            .bind(
              secret.description,
              secret.ciphertext,
              secret.iv,
              secret.updatedAt,
              secret.lastUsedAt,
              secret.id,
            ),
        )
        .pipe(Effect.asVoid),
    list: () =>
      query
        .all(raw.prepare(`SELECT ${COLUMNS} FROM secrets ORDER BY name`))
        .pipe(Effect.flatMap(decodeAll)),
    get: (id) =>
      query
        .first(raw.prepare(`SELECT ${COLUMNS} FROM secrets WHERE id = ?`).bind(id))
        .pipe(
          Effect.flatMap((row) =>
            row === null ? Effect.succeed(undefined) : query.decode(StoredSecret, row),
          ),
        ),
    getByNames: (names) =>
      names.length === 0
        ? Effect.succeed([])
        : query
            .all(
              raw
                .prepare(
                  `SELECT ${COLUMNS} FROM secrets WHERE name IN (${placeholders(names.length)})`,
                )
                .bind(...names),
            )
            .pipe(Effect.flatMap(decodeAll)),
    remove: (id) =>
      query.run(raw.prepare("DELETE FROM secrets WHERE id = ?").bind(id)).pipe(Effect.asVoid),
    markUsed: (names, at) =>
      names.length === 0
        ? Effect.void
        : query
            .run(
              raw
                .prepare(
                  `UPDATE secrets SET last_used_at = ? WHERE name IN (${placeholders(names.length)})`,
                )
                .bind(at, ...names),
            )
            .pipe(Effect.asVoid),
  });
};
