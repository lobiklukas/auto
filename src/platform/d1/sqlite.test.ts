import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { d1Query } from "./query.ts";
import { migratedSqlite } from "./testing.ts";

describe("sqliteD1Client", () => {
  it.effect("binds booleans as 0/1, like D1", () =>
    Effect.gen(function* () {
      const { client } = yield* migratedSqlite;
      const query = d1Query(client, (message) => message);
      const row = yield* query.first(
        client.prepare("SELECT ?1 AS yes, ?2 AS no").bind(true, false),
      );
      expect(row).toEqual({ yes: 1, no: 0 });
    }),
  );

  it.effect("fails a statement with a value it cannot bind as the query's error, not at bind", () =>
    Effect.gen(function* () {
      const { client } = yield* migratedSqlite;
      const query = d1Query(client, (message) => message);
      const statement = client.prepare("SELECT ?1 AS value").bind({ nested: true });
      expect(yield* Effect.flip(query.first(statement))).toContain("cannot bind");
      expect(yield* Effect.flip(query.batch([statement]))).toContain("cannot bind");
    }),
  );
});
