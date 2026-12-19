/**
 * The schedule ticker: for every automation with a `schedule` trigger, claim
 * its latest due slot (at most one per tick, so a server that was down catches
 * up with one late run instead of a storm) and record the slot's delivery and
 * run. A slot at or before the automation's baseline (`createdAt`, or the
 * latest trigger edit) is skipped, so a new or edited automation does not fire
 * for a moment before it existed. A disabled automation's slot is still
 * claimed (advancing its state) and its delivery is recorded `ignored`.
 */
import { Cron, Context, DateTime, Effect, Layer, Schedule } from "effect";
import type { Automation, AutomationStorageError } from "../domain/Automation.ts";
import type { AutomationId } from "../domain/Ids.ts";
import {
  type ScheduleTickResult,
  type ScheduleTrigger,
  parseSchedule,
} from "../domain/Schedule.ts";
import { Automations } from "./automations.ts";
import { Deliveries } from "./deliveries.ts";
import { ScheduleStore } from "./stores.ts";

/** How often the long-lived hosts tick the scheduler. */
export const SCHEDULE_TICK_INTERVAL = "15 seconds";

type AutomationOutcome = "fired" | "ignored" | "skipped" | "failed";

export type SchedulerShape = {
  /** Claims and records every due schedule slot at `now` (default: the current clock). */
  readonly tick: (
    now?: DateTime.DateTime.Input,
  ) => Effect.Effect<ScheduleTickResult, AutomationStorageError>;
};

export class Scheduler extends Context.Service<Scheduler, SchedulerShape>()("auto/Scheduler") {}

const latestDueSlot = (trigger: ScheduleTrigger, now: DateTime.DateTime): string => {
  const cron = parseSchedule(trigger);
  // `Cron.prev` is strict, so +1 ms includes a slot exactly at `now`.
  const due = Cron.prev(cron, DateTime.add(now, { milliseconds: 1 }));
  return DateTime.formatIso(DateTime.makeUnsafe(due));
};

const make = Effect.gen(function* () {
  const automations = yield* Automations;
  const schedules = yield* ScheduleStore;
  const deliveries = yield* Deliveries;

  const tickAutomation = Effect.fn("Scheduler.tickAutomation")(function* (
    automation: Automation,
    trigger: ScheduleTrigger,
    now: DateTime.DateTime,
  ) {
    const slot = latestDueSlot(trigger, now);
    if (slot <= automation.createdAt) return "skipped" satisfies AutomationOutcome;
    if (!(yield* schedules.claimSlot({ automationId: automation.id, slot }))) {
      return "skipped" satisfies AutomationOutcome;
    }
    const { delivery } = yield* deliveries.recordScheduled({
      automation,
      trigger,
      scheduledFor: slot,
    });
    if (delivery.status === "accepted") return "fired" satisfies AutomationOutcome;
    if (delivery.status === "ignored") return "ignored" satisfies AutomationOutcome;
    yield* Effect.logWarning(
      `scheduled delivery ${delivery.id} of ${automation.id} ended ${delivery.status}: ${delivery.reason ?? "no reason"}`,
    );
    return "failed" satisfies AutomationOutcome;
  });

  const tick = Effect.fn("Scheduler.tick")(function* (nowInput?: DateTime.DateTime.Input) {
    const now = nowInput === undefined ? yield* DateTime.now : DateTime.makeUnsafe(nowInput);
    const fired: AutomationId[] = [];
    const ignored: AutomationId[] = [];
    for (const automation of yield* automations.list()) {
      if (automation.trigger.kind !== "schedule") continue;
      const trigger = automation.trigger;
      const outcome = yield* tickAutomation(automation, trigger, now).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not run scheduled automation ${automation.id}`, cause).pipe(
            Effect.as("failed" as const),
          ),
        ),
      );
      if (outcome === "fired") fired.push(automation.id);
      if (outcome === "ignored") ignored.push(automation.id);
    }
    return { fired, ignored } satisfies ScheduleTickResult;
  });

  return Scheduler.of({ tick });
});

export const SchedulerLive = Layer.effect(Scheduler, make);

/** Runs `Scheduler.tick` every 15 seconds, logging failures and surviving defects. */
export const runScheduleTicker = Effect.gen(function* () {
  const scheduler = yield* Scheduler;
  const pass = scheduler.tick().pipe(
    Effect.flatMap(({ fired, ignored }) =>
      fired.length + ignored.length === 0
        ? Effect.void
        : Effect.logInfo("ran scheduled automations").pipe(
            Effect.annotateLogs({ fired: fired.length, ignored: ignored.length }),
          ),
    ),
    Effect.catch((error) => Effect.logWarning("could not run scheduled automations", error)),
    // A defect in one pass is logged, not allowed to stop the timer for good.
    Effect.catchDefect((defect) => Effect.logError("scheduled tick failed", defect)),
  );
  return yield* pass.pipe(Effect.repeat(Schedule.spaced(SCHEDULE_TICK_INTERVAL)));
});
