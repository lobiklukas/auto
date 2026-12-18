/**
 * The `D1Client` the stores use, over a SQLite database through `node:sqlite`,
 * which both Bun (the self-hosted server) and Node (the tests) provide. Like
 * D1, a batch is one transaction and booleans bind as 0/1. The connection is
 * synchronous, so a statement or a batch never interleaves with another one.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { messageOf } from "../../core/errorMessage.ts";
import type { D1Client, D1Statement } from "./query.ts";

/**
 * How long a write waits for another connection's lock (the sqlite3 shell). The driver is
 * synchronous, so the wait blocks the whole server: keep it short.
 */
const BUSY_TIMEOUT_MS = 1000;

export class SqliteOpenFailed extends Schema.TaggedError<SqliteOpenFailed>()("SqliteOpenFailed", {
  message: Schema.String,
}) {}

/** Called as a statement runs, inside the store's error handling, so a bad value is a typed failure. */
const sqlValue = (value: unknown): SQLInputValue => {
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new TypeError(`D1 cannot bind a value of type ${typeof value}`);
};

/** A statement that also reads its rows synchronously, so `batch` can run it in a transaction. */
class SqliteStatement implements D1Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: ReadonlyArray<unknown>,
  ) {}

  rows(): ReadonlyArray<unknown> {
    return this.db
      .prepare(this.sql)
      .all(...this.values.map(sqlValue))
      .map((row) => ({ ...row }));
  }

  bind(...values: unknown[]): D1Statement {
    return new SqliteStatement(this.db, this.sql, values);
  }

  async all() {
    return { results: this.rows() };
  }

  async first() {
    return this.rows()[0] ?? null;
  }

  async run() {
    const { changes } = this.db.prepare(this.sql).run(...this.values.map(sqlValue));
    return { meta: { changes: Number(changes) } };
  }
}

/** Runs `body` in one write transaction; rolls back and rethrows `body`'s error on failure. */
export const transaction = <A>(db: DatabaseSync, body: () => A): A => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite may already have rolled back (e.g. on a full disk); a second ROLLBACK would hide `error`.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
};

export const sqliteD1Client = (db: DatabaseSync): D1Client => ({
  prepare: (sql) => new SqliteStatement(db, sql, []),
  batch: async (statements) =>
    transaction(db, () =>
      statements.map((each) => {
        if (!(each instanceof SqliteStatement)) {
          throw new TypeError("not a statement of this database");
        }
        return { results: each.rows() };
      }),
    ),
});

/**
 * Opens (creating if needed) the database file in WAL mode, closed with the
 * scope. WAL lets readers go on while a write commits.
 */
export const openSqlite = Effect.fn("Sqlite.open")(function* (filename: string) {
  const failed = (error: unknown) =>
    new SqliteOpenFailed({ message: `cannot open ${filename}: ${messageOf(error)}` });
  const db = yield* Effect.acquireRelease(
    Effect.try({ try: () => new DatabaseSync(filename), catch: failed }),
    (db) => Effect.sync(() => db.close()),
  );
  yield* Effect.try({
    try: () => {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      db.exec("PRAGMA journal_mode = WAL");
    },
    catch: failed,
  });
  return db;
});
