/**
 * A `D1Client` over an in-memory `node:sqlite` database with the repository's
 * migrations applied, so the D1 stores' SQL runs for real in the unit tests.
 * D1 is SQLite; like D1, a batch is one transaction and booleans bind as 0/1.
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Client, D1Statement } from "./query.ts";

const MIGRATIONS_DIR = new URL("../../../../migrations/", import.meta.url);

/** The `.sql` files of `migrations/`, in the order they apply. */
export const migrationFiles = (): ReadonlyArray<string> =>
  readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();

export const migrationSql = (name: string): string =>
  readFileSync(new URL(name, MIGRATIONS_DIR), "utf8");

const sqlValue = (value: unknown): SQLInputValue => {
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new TypeError(`D1 cannot bind a value of type ${typeof value}`);
};

/** How each statement this module made reads its rows synchronously, for `batch`. */
const readers = new WeakMap<D1Statement, () => ReadonlyArray<unknown>>();

const statement = (
  db: DatabaseSync,
  sql: string,
  values: ReadonlyArray<SQLInputValue>,
): D1Statement => {
  const rows = (): ReadonlyArray<unknown> =>
    db
      .prepare(sql)
      .all(...values)
      .map((row) => ({ ...row }));
  const self: D1Statement = {
    bind: (...next) => statement(db, sql, next.map(sqlValue)),
    all: async () => ({ results: rows() }),
    first: async () => rows()[0] ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
  };
  readers.set(self, rows);
  return self;
};

/** A fresh database; `batch` runs synchronously, so no other statement can interleave. */
export const sqliteD1 = (options: { readonly migrations?: ReadonlyArray<string> } = {}) => {
  const db = new DatabaseSync(":memory:");
  for (const name of options.migrations ?? migrationFiles()) db.exec(migrationSql(name));
  const client: D1Client = {
    prepare: (sql) => statement(db, sql, []),
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        const results = statements.map((each) => {
          const read = readers.get(each);
          if (read === undefined) throw new TypeError("not a statement of this database");
          return { results: read() };
        });
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { client, db };
};
