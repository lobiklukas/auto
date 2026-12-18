import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { AutomationStore, RunLogStore, RunStore } from "../../../core/stores.ts";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { d1Stores } from "./index.ts";
import { migrationFiles, migrationSql, sqliteD1 } from "./testing.ts";

const AUTOMATION = AutomationId.make(`aut_${"1".repeat(26)}`);
const RUNNING = RunId.make(`run_${"1".repeat(26)}`);
const SUCCEEDED = RunId.make(`run_${"2".repeat(26)}`);
const STARTED = "2026-01-01T00:00:00.000Z";
const FINISHED = "2026-01-01T00:00:05.000Z";

/** A database migrated to 0001, given 0001 rows, then migrated the rest of the way. */
const upgradedFrom0001 = () => {
  const [initial = "", ...later] = migrationFiles();
  const { client, db } = sqliteD1({ migrations: [initial] });
  db.prepare(
    "INSERT INTO automations (id, name, repo, env, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(
    AUTOMATION,
    "hello",
    "examples/hello-auto",
    JSON.stringify([{ key: "GREETING", value: "hola" }]),
    STARTED,
  );
  const insertRun = db.prepare(
    "INSERT INTO runs (id, automation_id, status, event, stdout, stderr, exit_code, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insertRun.run(RUNNING, AUTOMATION, "running", "{}", "out\n", "err\n", null, STARTED, null);
  insertRun.run(
    SUCCEEDED,
    AUTOMATION,
    "succeeded",
    JSON.stringify({ name: "auto" }),
    "hola, auto!\n",
    "",
    0,
    STARTED,
    FINISHED,
  );
  for (const name of later) db.exec(migrationSql(name));
  return client;
};

describe("D1 migrations", () => {
  it.effect("upgrade a 0001 database with data to rows the v1 stores read", () =>
    Effect.gen(function* () {
      expect(migrationFiles()[0]).toBe("0001_init.sql");
      const automation = yield* (yield* AutomationStore).get(AUTOMATION);
      expect(automation).toMatchObject({
        name: "hello",
        ref: null,
        autoDir: ".auto",
        env: [{ key: "GREETING", value: "hola" }],
        secrets: [],
        trigger: { kind: "http" },
        concurrency: 1,
        maxAttempts: 3,
        dedupe: "active",
        enabled: true,
        updatedAt: STARTED,
      });

      const runs = yield* RunStore;
      expect(yield* runs.get(RUNNING)).toMatchObject({
        status: "interrupted",
        error: "interrupted by the v1 upgrade",
        attempt: 1,
        queuedAt: STARTED,
        finishedAt: STARTED,
      });
      expect(yield* runs.get(SUCCEEDED)).toMatchObject({
        status: "succeeded",
        event: { name: "auto" },
        exitCode: 0,
        finishedAt: FINISHED,
      });

      const logs = yield* RunLogStore;
      const chunks = (id: RunId) =>
        logs
          .list(id, { after: 0, limit: 10 })
          .pipe(Effect.map((page) => page.map((chunk) => [chunk.seq, chunk.stream, chunk.text])));
      expect(yield* chunks(RUNNING)).toEqual([
        [1, "stdout", "out\n"],
        [2, "stderr", "err\n"],
      ]);
      expect(yield* chunks(SUCCEEDED)).toEqual([[1, "stdout", "hola, auto!\n"]]);
      expect(
        yield* runs.claim({ workerId: "w", slots: 5, now: FINISHED, leaseExpiresAt: FINISHED }),
      ).toEqual([]);
    }).pipe(Effect.provide(Layer.suspend(() => d1Stores(upgradedFrom0001())))),
  );
});
