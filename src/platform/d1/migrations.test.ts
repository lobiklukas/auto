import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import {
  AutomationStore,
  NotificationStore,
  RunLogStore,
  RunStore,
  ScheduleStore,
} from "../../core/stores.ts";
import { AutomationId, NotificationId, RunId } from "../../domain/Ids.ts";
import type { Notification } from "../../domain/Notification.ts";
import { d1Stores } from "./index.ts";
import { applyMigrations, openMigratedSqlite, readMigrations } from "./migrations.ts";
import { openSqlite, sqliteD1Client } from "./sqlite.ts";
import { temporaryDatabasePath } from "./testing.ts";

const AUTOMATION = AutomationId.make(`aut_${"1".repeat(26)}`);
const RUNNING = RunId.make(`run_${"1".repeat(26)}`);
const SUCCEEDED = RunId.make(`run_${"2".repeat(26)}`);
const STARTED = "2026-01-01T00:00:00.000Z";
const FINISHED = "2026-01-01T00:00:05.000Z";

/** A previous boot that knew only 0001, and the rows it left behind. */
const bootAt0001 = (filename: string) =>
  Effect.gen(function* () {
    const [initial] = yield* readMigrations();
    if (initial === undefined) return yield* Effect.die(new Error("migrations/ is empty"));
    const db = yield* openSqlite(filename);
    expect(yield* applyMigrations(db, [initial])).toEqual(["0001_init.sql"]);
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
  }).pipe(Effect.scoped);

/** The v1 stores' view of the 0001 rows after the upgrade. */
const expectUpgradedRows = Effect.gen(function* () {
  const automation = yield* (yield* AutomationStore).get(AUTOMATION);
  expect(automation).toMatchObject({
    name: "hello",
    ref: null,
    autoDir: ".auto",
    env: [{ key: "GREETING", value: "hola" }],
    secrets: [],
    trigger: { kind: "http" },
    notify: null,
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
    result: null,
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

  const notifications = yield* NotificationStore;
  expect(yield* notifications.list({ limit: 10 })).toEqual([]);
  const notification: Notification = {
    id: NotificationId.make(`ntf_${"1".repeat(26)}`),
    automationId: AUTOMATION,
    runId: SUCCEEDED,
    secret: "SLACK_WEBHOOK",
    status: "failed",
    reason: "webhook URL is not http(s)",
    attemptedAt: FINISHED,
  };
  yield* notifications.record(notification);
  expect(yield* notifications.list({ runId: SUCCEEDED, limit: 10 })).toEqual([notification]);

  const schedules = yield* ScheduleStore;
  expect(yield* schedules.get(AUTOMATION)).toBeUndefined();
  expect(yield* schedules.claimSlot({ automationId: AUTOMATION, slot: FINISHED })).toBe(true);
  expect(yield* schedules.get(AUTOMATION)).toEqual({
    automationId: AUTOMATION,
    lastSlot: FINISHED,
  });
});

describe("SQLite migrations at boot", () => {
  it.effect("apply every file to a fresh database once, and nothing on the next boot", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabasePath;
      const names = (yield* readMigrations()).map((migration) => migration.name);
      expect(names).toEqual([
        "0001_init.sql",
        "0002_v1.sql",
        "0003_run_result.sql",
        "0004_notifications.sql",
        "0005_schedule.sql",
        "0006_run_spans.sql",
        "0007_team.sql",
      ]);

      const first = yield* Effect.scoped(openMigratedSqlite(filename));
      expect(first.applied).toEqual(names);

      const second = yield* Effect.scoped(
        Effect.gen(function* () {
          const { db, applied } = yield* openMigratedSqlite(filename);
          const recorded = db.prepare("SELECT name FROM auto_migrations ORDER BY name").all();
          const journal = db.prepare("PRAGMA journal_mode").get();
          return { applied, recorded, journal };
        }),
      );
      expect(second.applied).toEqual([]);
      expect(second.recorded.map((row) => ({ ...row }))).toEqual(names.map((name) => ({ name })));
      expect({ ...second.journal }).toEqual({ journal_mode: "wal" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("upgrade a database a 0001 boot left, with its data, to rows the v1 stores read", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabasePath;
      yield* bootAt0001(filename);
      const { db, applied } = yield* openMigratedSqlite(filename);
      expect(applied).toEqual([
        "0002_v1.sql",
        "0003_run_result.sql",
        "0004_notifications.sql",
        "0005_schedule.sql",
        "0006_run_spans.sql",
        "0007_team.sql",
      ]);
      yield* expectUpgradedRows.pipe(
        Effect.provide(Layer.suspend(() => d1Stores(sqliteD1Client(db)))),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("roll back a failing migration, leaving the last whole one recorded", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabasePath;
      const db = yield* openSqlite(filename);
      const failure = yield* applyMigrations(db, [
        { name: "0001_ok.sql", sql: "CREATE TABLE kept (id TEXT);" },
        { name: "0002_bad.sql", sql: "CREATE TABLE dropped (id TEXT); SELECT * FROM missing;" },
      ]).pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "MigrationFailed", name: "0002_bad.sql" });
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row["name"]);
      expect(tables).toEqual(["auto_migrations", "kept"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
