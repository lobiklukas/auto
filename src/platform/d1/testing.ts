/**
 * Store test support: the D1 stores over the production SQLite driver, on a
 * fresh file in a temporary directory with `migrations/` applied at "boot".
 */
import { NodeServices } from "@effect/platform-node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type { Stores } from "../../core/stores.ts";
import { d1Stores } from "./index.ts";
import { openMigratedSqlite } from "./migrations.ts";
import { sqliteD1Client } from "./sqlite.ts";

/** A database file path in a temporary directory removed with the scope. */
export const temporaryDatabasePath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-sqlite-" });
  return path.join(dir, "auto.db");
});

/** A migrated database file and its `D1Client`, removed with the scope. */
export const migratedSqlite = Effect.gen(function* () {
  const { db } = yield* openMigratedSqlite(yield* temporaryDatabasePath);
  return { db, client: sqliteD1Client(db) };
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

export const sqliteTestStores: Layer.Layer<Stores> = Layer.unwrap(
  Effect.map(migratedSqlite, ({ client }) => d1Stores(client)),
);
