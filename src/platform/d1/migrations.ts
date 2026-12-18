/**
 * The SQL files in `migrations/` (the ones Alchemy applies to D1), applied to
 * a SQLite database at boot. Each file runs once, in name order, in one
 * transaction with the `auto_migrations` row that records it, so a boot that
 * fails midway leaves the database at its last whole migration.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { messageOf } from "../../core/errorMessage.ts";
import { nowIso } from "../../core/time.ts";
import { openSqlite, transaction } from "./sqlite.ts";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../migrations/", import.meta.url));

export type Migration = { readonly name: string; readonly sql: string };

export class MigrationFailed extends Schema.TaggedError<MigrationFailed>()("MigrationFailed", {
  name: Schema.String,
  message: Schema.String,
}) {}

/** The `.sql` files of `migrations/`, in the order they apply. */
export const readMigrations = Effect.fn("SqliteMigrations.read")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = (yield* fs.readDirectory(MIGRATIONS_DIR))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return yield* Effect.forEach(names, (name) =>
    fs
      .readFileString(path.join(MIGRATIONS_DIR, name))
      .pipe(Effect.map((sql): Migration => ({ name, sql }))),
  );
});

/** Applies the migrations `db` has not recorded yet; returns their names. */
export const applyMigrations = Effect.fn("SqliteMigrations.apply")(function* (
  db: DatabaseSync,
  migrations: ReadonlyArray<Migration>,
) {
  const failed = (name: string) => (error: unknown) =>
    new MigrationFailed({ name, message: messageOf(error) });
  yield* Effect.try({
    try: () =>
      db.exec(
        "CREATE TABLE IF NOT EXISTS auto_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
      ),
    catch: failed("auto_migrations"),
  });
  const at = yield* nowIso;
  const applied = yield* Effect.forEach(migrations, (migration) =>
    Effect.try({
      // Checked inside the write transaction, so two processes booting at once apply a file once.
      try: () =>
        transaction(db, () => {
          const recorded = db
            .prepare("SELECT 1 FROM auto_migrations WHERE name = ?")
            .get(migration.name);
          if (recorded !== undefined) return [];
          db.exec(migration.sql);
          db.prepare("INSERT INTO auto_migrations (name, applied_at) VALUES (?, ?)").run(
            migration.name,
            at,
          );
          return [migration.name];
        }),
      catch: failed(migration.name),
    }),
  );
  return applied.flat();
});

/** Opens the database file and brings it up to date; it closes with the scope. */
export const openMigratedSqlite = Effect.fn("SqliteMigrations.openMigrated")(function* (
  filename: string,
) {
  const db = yield* openSqlite(filename);
  const applied = yield* applyMigrations(db, yield* readMigrations());
  return { db, applied };
});
