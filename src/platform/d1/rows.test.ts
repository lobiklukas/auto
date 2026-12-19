import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Automation } from "../../domain/Automation.ts";
import { Delivery } from "../../domain/Delivery.ts";
import { makeD1AutomationStore } from "./automations.ts";
import { makeD1DeliveryStore } from "./deliveries.ts";
import { migratedSqlite } from "./testing.ts";

const automation = Schema.decodeUnknownSync(Automation)({
  id: "aut_00000000000000000000000001",
  name: "nightly",
  repo: "https://example.com/repo.git",
  ref: "main",
  autoDir: ".auto",
  env: [{ key: "MODE", value: "full" }],
  secrets: [{ secret: "API_KEY", env: "KEY" }],
  trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
  notify: { secret: "SLACK_WEBHOOK", on: ["failed"] },
  concurrency: 2,
  maxAttempts: 3,
  dedupe: "active",
  enabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const delivery = Schema.decodeUnknownSync(Delivery)({
  id: "dlv_00000000000000000000000001",
  automationId: automation.id,
  source: "http",
  status: "pending",
  reason: null,
  receivedAt: "2026-01-01T00:00:01.000Z",
  evaluatedAt: null,
  headers: { "content-type": "application/json" },
  body: { name: "auto", nested: [1, { ok: true }] },
  event: null,
  dedupeKey: null,
  runId: null,
});

describe("D1 rows", () => {
  it.effect("store an automation's JSON columns and flag as its row schema encodes them", () =>
    Effect.gen(function* () {
      const { client, db } = yield* migratedSqlite;
      const store = makeD1AutomationStore(client);
      yield* store.insert(automation);
      expect(yield* store.get(automation.id)).toEqual(automation);
      expect(db.prepare("SELECT env, trigger, notify, enabled FROM automations").get()).toEqual({
        env: JSON.stringify(automation.env),
        trigger: JSON.stringify(automation.trigger),
        notify: JSON.stringify(automation.notify),
        enabled: 0,
      });

      const enabled = { ...automation, enabled: true, env: [], notify: null };
      yield* store.update(enabled);
      expect(db.prepare("SELECT notify, enabled FROM automations").get()).toEqual({
        notify: "null",
        enabled: 1,
      });
      expect(yield* store.list()).toEqual([enabled]);
    }),
  );

  it.effect("store and read back a schedule trigger's cron and timezone", () =>
    Effect.gen(function* () {
      const { client } = yield* migratedSqlite;
      const scheduled: Automation = {
        ...automation,
        trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
      };
      const store = makeD1AutomationStore(client);
      yield* store.insert(scheduled);
      expect(yield* store.get(scheduled.id)).toEqual(scheduled);
    }),
  );

  it.effect("store a delivery's headers, body and event as JSON and read them back", () =>
    Effect.gen(function* () {
      const { client } = yield* migratedSqlite;
      yield* makeD1AutomationStore(client).insert(automation);
      const store = makeD1DeliveryStore(client);
      yield* store.insert(delivery);
      expect(yield* store.get(delivery.id)).toEqual(delivery);

      const accepted: Delivery = { ...delivery, status: "accepted", event: { name: "auto" } };
      yield* store.update(accepted);
      expect(yield* store.list({ limit: 10 })).toEqual([accepted]);
    }),
  );
});
