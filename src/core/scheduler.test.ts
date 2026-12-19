import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { type Automation, AutomationStorageError } from "../domain/Automation.ts";
import { testAutomation } from "../domain/testing.ts";
import { Automations } from "./automations.ts";
import { Deliveries } from "./deliveries.ts";
import { Runs } from "./runs.ts";
import { runScheduleTicker, Scheduler } from "./scheduler.ts";
import { AutomationStore, ScheduleStore } from "./stores.ts";
import { testCore } from "./testing.ts";

const CREATED_AT = "2026-01-01T00:00:00.000Z";
const SLOT = "2026-01-01T03:00:00.000Z";
const AFTER_SLOT = "2026-01-01T03:00:05.000Z";

const scheduleAutomation = (
  n: number,
  overrides: Partial<typeof Automation.Encoded> = {},
): Automation =>
  testAutomation({
    id: `aut_${String(n).padStart(26, "0")}`,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    trigger: { kind: "schedule", cron: "0 3 * * *" },
    ...overrides,
  });

const expectedEvent = (scheduledFor: string, timezone = "UTC") => ({
  source: "schedule" as const,
  scheduledFor,
  cron: "0 3 * * *",
  timezone,
});

const insert = (automation: Automation) =>
  Effect.flatMap(AutomationStore, (store) => store.insert(automation));

const tick = (now?: string) => Effect.flatMap(Scheduler, (scheduler) => scheduler.tick(now));

const deliveriesOf = (automation: Automation) =>
  Effect.flatMap(Deliveries, (deliveries) =>
    deliveries.list({ automationId: automation.id, limit: 10 }),
  );

const runsOf = (automation: Automation) =>
  Effect.flatMap(Runs, (runs) => runs.list({ automationId: automation.id, limit: 10 }));

describe("Scheduler.tick", () => {
  it.effect("fires a due slot once, recording an accepted delivery and a queued run", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1);
      yield* insert(automation);

      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [automation.id], ignored: [] });
      const [delivery] = yield* deliveriesOf(automation);
      expect(delivery).toMatchObject({
        source: "schedule",
        status: "accepted",
        reason: null,
        body: expectedEvent(SLOT),
        event: expectedEvent(SLOT),
        dedupeKey: `schedule:${SLOT}`,
      });
      const [run] = yield* runsOf(automation);
      expect(run).toMatchObject({
        status: "queued",
        deliveryId: delivery?.id,
        event: expectedEvent(SLOT),
        dedupeKey: `schedule:${SLOT}`,
      });
      expect(delivery?.runId).toBe(run?.id);

      // The slot was claimed: another tick at the same time does nothing.
      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [], ignored: [] });
      expect(yield* deliveriesOf(automation)).toHaveLength(1);
      expect(yield* runsOf(automation)).toHaveLength(1);

      // The next day's slot fires.
      expect(yield* tick("2026-01-02T03:00:01.000Z")).toEqual({
        fired: [automation.id],
        ignored: [],
      });
      expect(yield* runsOf(automation)).toHaveLength(2);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("fires a non-UTC schedule at its local instant and records the timezone", () =>
    Effect.gen(function* () {
      const berlin = scheduleAutomation(1, {
        trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
      });
      yield* insert(berlin);
      const slot = "2026-01-01T02:00:00.000Z"; // 03:00 in Europe/Berlin in January
      const now = "2026-01-01T02:00:05.000Z";

      expect(yield* tick(now)).toEqual({ fired: [berlin.id], ignored: [] });
      const [delivery] = yield* deliveriesOf(berlin);
      expect(delivery).toMatchObject({
        source: "schedule",
        status: "accepted",
        body: expectedEvent(slot, "Europe/Berlin"),
        event: expectedEvent(slot, "Europe/Berlin"),
        dedupeKey: `schedule:${slot}`,
      });
      expect(yield* runsOf(berlin)).toHaveLength(1);

      // A second pass at the same instant is a no-op.
      expect(yield* tick(now)).toEqual({ fired: [], ignored: [] });
      expect(yield* deliveriesOf(berlin)).toHaveLength(1);
      expect(yield* runsOf(berlin)).toHaveLength(1);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("two concurrent ticks never both fire the same slot", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1);
      yield* insert(automation);
      const [first, second] = yield* Effect.all([tick(AFTER_SLOT), tick(AFTER_SLOT)], {
        concurrency: "unbounded",
      });
      expect([...(first?.fired ?? []), ...(second?.fired ?? [])]).toEqual([automation.id]);
      expect([...(first?.ignored ?? []), ...(second?.ignored ?? [])]).toEqual([]);
      expect(yield* runsOf(automation)).toHaveLength(1);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("does not fire a slot at or before the automation's creation", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1, { createdAt: SLOT, updatedAt: SLOT });
      yield* insert(automation);

      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [], ignored: [] });
      expect(yield* deliveriesOf(automation)).toEqual([]);
      expect(yield* runsOf(automation)).toEqual([]);
      expect(yield* Effect.flatMap(ScheduleStore, (store) => store.get(automation.id))).toBe(
        undefined,
      );

      expect(yield* tick("2026-01-02T03:00:01.000Z")).toEqual({
        fired: [automation.id],
        ignored: [],
      });
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("records a disabled automation's due slot ignored, without a run, and advances", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1, { enabled: false });
      yield* insert(automation);

      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [], ignored: [automation.id] });
      const [delivery] = yield* deliveriesOf(automation);
      expect(delivery).toMatchObject({
        source: "schedule",
        status: "ignored",
        reason: "automation is disabled",
        body: expectedEvent(SLOT),
        event: null,
        runId: null,
        dedupeKey: `schedule:${SLOT}`,
      });
      expect(yield* runsOf(automation)).toEqual([]);
      expect(yield* Effect.flatMap(ScheduleStore, (store) => store.get(automation.id))).toEqual({
        automationId: automation.id,
        lastSlot: SLOT,
      });

      // Claimed already, so a second tick is a no-op.
      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [], ignored: [] });
      expect(yield* deliveriesOf(automation)).toHaveLength(1);

      const enabled: Automation = { ...automation, enabled: true, updatedAt: AFTER_SLOT };
      yield* Effect.flatMap(AutomationStore, (store) => store.update(enabled));
      expect(yield* tick("2026-01-02T03:00:01.000Z")).toEqual({
        fired: [automation.id],
        ignored: [],
      });
      expect(yield* runsOf(automation)).toHaveLength(1);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("after downtime fires only the latest due slot, not every missed one", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1);
      yield* insert(automation);

      expect(yield* tick("2026-01-03T04:00:00.000Z")).toEqual({
        fired: [automation.id],
        ignored: [],
      });
      const [delivery] = yield* deliveriesOf(automation);
      expect(delivery?.event).toEqual(expectedEvent("2026-01-03T03:00:00.000Z"));
      expect(yield* runsOf(automation)).toHaveLength(1);
      expect(yield* Effect.flatMap(ScheduleStore, (store) => store.get(automation.id))).toEqual({
        automationId: automation.id,
        lastSlot: "2026-01-03T03:00:00.000Z",
      });
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("respects the automation's dedupe policy for the slot's key", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1, { dedupe: "active" });
      yield* insert(automation);
      const existing = yield* (yield* Runs).enqueue({
        automation,
        event: { existing: true },
        dedupeKey: `schedule:${SLOT}`,
        deliveryId: null,
      });

      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [automation.id], ignored: [] });
      const [delivery] = yield* deliveriesOf(automation);
      expect(delivery).toMatchObject({
        status: "accepted",
        reason: `duplicate of ${existing.run.id}`,
        runId: existing.run.id,
        dedupeKey: `schedule:${SLOT}`,
      });
      expect(yield* runsOf(automation)).toEqual([existing.run]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("one automation's failure does not stop the others", () =>
    Effect.gen(function* () {
      // A trigger with no matching date (accepted by `Cron.parse`) throws when the slot is found.
      const failing: Automation = {
        ...scheduleAutomation(1),
        trigger: { kind: "schedule", cron: "0 0 30 2 *" },
      };
      const second = scheduleAutomation(2);
      yield* insert(failing);
      yield* insert(second);
      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [second.id], ignored: [] });
      expect(yield* runsOf(failing)).toEqual([]);
    }).pipe(Effect.provide(testCore())),
  );
});

describe("schedule baseline", () => {
  it.effect("editing a schedule advances its baseline so retroactive slots do not fire", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const created = yield* automations.create({
        name: "nightly",
        repo: "r",
        trigger: { kind: "schedule", cron: "0 3 * * *" },
      });
      const editedAt = "2030-01-01T02:00:00.000Z";
      yield* TestClock.setTime(Date.parse(editedAt));
      const edited = yield* automations.patch(created.id, {
        trigger: { kind: "schedule", cron: "0 2 * * *" },
      });
      expect(edited.updatedAt).toBe(editedAt);
      expect(yield* Effect.flatMap(ScheduleStore, (store) => store.get(created.id))).toEqual({
        automationId: created.id,
        lastSlot: editedAt,
      });

      // 02:00 is now due under the new expression and after createdAt, but the edit claimed it.
      expect(yield* tick(editedAt)).toEqual({ fired: [], ignored: [] });
      expect(yield* tick("2030-01-02T02:00:01.000Z")).toEqual({
        fired: [created.id],
        ignored: [],
      });
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("switching an automation to a schedule advances its baseline too", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const created = yield* automations.create({ name: "later", repo: "r" });
      const editedAt = "2030-01-01T02:00:00.000Z";
      yield* TestClock.setTime(Date.parse(editedAt));
      yield* automations.patch(created.id, {
        trigger: { kind: "schedule", cron: "0 2 * * *" },
      });
      expect(yield* tick(editedAt)).toEqual({ fired: [], ignored: [] });
      expect(yield* tick("2030-01-02T02:00:01.000Z")).toEqual({
        fired: [created.id],
        ignored: [],
      });
    }).pipe(Effect.provide(testCore())),
  );
});

describe("schedule replay", () => {
  it.effect("replays a schedule delivery with its stored event, without claiming a slot", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1, { dedupe: "none" });
      yield* insert(automation);
      yield* tick(AFTER_SLOT);
      const [original] = yield* deliveriesOf(automation);
      if (original === undefined) return yield* Effect.die(new Error("no scheduled delivery"));

      const replayed = yield* (yield* Deliveries).replay(original.id);
      expect(replayed).toMatchObject({
        source: "schedule",
        status: "accepted",
        body: expectedEvent(SLOT),
        event: expectedEvent(SLOT),
        dedupeKey: null,
      });
      expect(replayed.runId).not.toBe(original.runId);
      expect(yield* runsOf(automation)).toHaveLength(2);
      expect(yield* Effect.flatMap(ScheduleStore, (store) => store.get(automation.id))).toEqual({
        automationId: automation.id,
        lastSlot: SLOT,
      });
      // The slot is still claimed: the replay did not make the ticker fire again.
      expect(yield* tick(AFTER_SLOT)).toEqual({ fired: [], ignored: [] });
    }).pipe(Effect.provide(testCore())),
  );
});

describe("runScheduleTicker", () => {
  it.effect("fires a due automation on the timer", () =>
    Effect.gen(function* () {
      const automation = scheduleAutomation(1, {
        createdAt: "1969-12-31T00:00:00.000Z",
        updatedAt: "1969-12-31T00:00:00.000Z",
        trigger: { kind: "schedule", cron: "* * * * *" },
      });
      yield* insert(automation);
      yield* runScheduleTicker.pipe(Effect.forkScoped);
      yield* TestClock.adjust("15 seconds");
      expect(yield* runsOf(automation)).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(testCore())),
  );

  it.effect("keeps its timer after a pass dies or fails", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const scheduler = Scheduler.of({
        tick: () =>
          Ref.updateAndGet(calls, (n) => n + 1).pipe(
            Effect.flatMap((n) =>
              n === 1
                ? Effect.die(new Error("boom"))
                : n === 2
                  ? Effect.fail(new AutomationStorageError({ message: "database is locked" }))
                  : Effect.succeed({ fired: [], ignored: [] }),
            ),
          ),
      });
      yield* runScheduleTicker.pipe(Effect.provideService(Scheduler, scheduler), Effect.forkScoped);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Ref.get(calls)).toBe(3);
    }).pipe(Effect.scoped),
  );
});
