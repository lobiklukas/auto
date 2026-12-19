/**
 * The `schedule` trigger: a cron expression (optional IANA timezone, default
 * UTC) that fires an automation on its due slots. Cron parsing, timezone
 * validation and next-fire previews use Effect's `Cron`.
 */
import { Cron, DateTime, Option, Result, Schema } from "effect";
import { AutomationId, Timestamp } from "./Ids.ts";

export const DEFAULT_SCHEDULE_TIMEZONE = "UTC";

/** A cron expression and timezone parsed into an Effect `Cron`; a failure is the parser's message. */
export const parseCron = (
  cron: string,
  timezone?: string | undefined,
): Result.Result<Cron.Cron, string> => {
  const zone =
    timezone === undefined || timezone.trim() === "" ? DEFAULT_SCHEDULE_TIMEZONE : timezone.trim();
  const parsed = Cron.parse(cron.trim(), zone);
  if (Result.isFailure(parsed)) return Result.fail(parsed.failure.message);
  try {
    // `Cron.parse` accepts an impossible combination such as Feb 30, which fails only when it is matched.
    Cron.next(parsed.success, "2000-01-01T00:00:00.000Z");
  } catch {
    return Result.fail("no matching date");
  }
  return Result.succeed(parsed.success);
};

/** A 5- or 6-field cron expression (Effect `Cron.parse`). */
export const CronExpression = Schema.Trim.pipe(
  Schema.check(Schema.isNonEmpty({ message: "cron expression is required" })),
  Schema.check(
    Schema.makeFilter((cron: string) => {
      const parsed = parseCron(cron);
      return Result.isSuccess(parsed) ? undefined : `invalid cron expression: ${parsed.failure}`;
    }),
  ),
);
export type CronExpression = typeof CronExpression.Type;

/** An IANA timezone name, e.g. `UTC` or `Europe/Berlin`. */
export const Timezone = Schema.Trim.pipe(
  Schema.check(Schema.isNonEmpty({ message: "timezone must not be blank" })),
  Schema.check(
    Schema.makeFilter((timezone: string) =>
      Option.isSome(DateTime.zoneMakeNamed(timezone))
        ? undefined
        : `unknown timezone: ${timezone} (use an IANA name such as UTC or Europe/Berlin)`,
    ),
  ),
);
export type Timezone = typeof Timezone.Type;

export const ScheduleTrigger = Schema.Struct({
  kind: Schema.Literal("schedule"),
  cron: CronExpression,
  /** Defaults to UTC; stored only when set. */
  timezone: Schema.optional(Timezone),
});
export type ScheduleTrigger = typeof ScheduleTrigger.Type;

/** The event a `schedule` trigger hands to its run (`AUTO_EVENT`): one due slot. */
export const ScheduleEvent = Schema.Struct({
  source: Schema.Literal("schedule"),
  scheduledFor: Timestamp,
  cron: Schema.String,
  timezone: Schema.String,
});
export type ScheduleEvent = typeof ScheduleEvent.Type;

export const scheduleEvent = (
  trigger: ScheduleTrigger,
  scheduledFor: Timestamp,
): ScheduleEvent => ({
  source: "schedule",
  scheduledFor,
  cron: trigger.cron,
  timezone: trigger.timezone ?? DEFAULT_SCHEDULE_TIMEZONE,
});

/** The trigger's schedule as Effect's `Cron`; the trigger schema already validated it. */
export const parseSchedule = (trigger: ScheduleTrigger): Cron.Cron =>
  Cron.parseUnsafe(trigger.cron, trigger.timezone ?? DEFAULT_SCHEDULE_TIMEZONE);

/** Up to `count` scheduled instants strictly after `from`, as ISO UTC timestamps. */
export const scheduleFires = (
  cron: Cron.Cron,
  from: DateTime.DateTime.Input,
  count: number,
): ReadonlyArray<string> => {
  if (!Number.isInteger(count) || count <= 0) return [];
  const fires: Array<string> = [];
  for (const date of Cron.sequence(cron, from)) {
    fires.push(DateTime.formatIso(DateTime.makeUnsafe(date)));
    if (fires.length >= count) break;
  }
  return fires;
};

/** The latest claimed scheduled instant for an automation, ISO UTC. */
export const ScheduleState = Schema.Struct({
  automationId: AutomationId,
  lastSlot: Timestamp,
});
export type ScheduleState = typeof ScheduleState.Type;

/** The summary of one scheduler tick: automations whose delivery was accepted, and ignored ones. */
export const ScheduleTickResult = Schema.Struct({
  fired: Schema.Array(AutomationId),
  ignored: Schema.Array(AutomationId),
});
export type ScheduleTickResult = typeof ScheduleTickResult.Type;

export class ScheduleStorageError extends Schema.TaggedError<ScheduleStorageError>()(
  "ScheduleStorageError",
  { message: Schema.String },
) {}
