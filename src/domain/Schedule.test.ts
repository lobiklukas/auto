import { describe, expect, it } from "@effect/vitest";
import { Cron, Result, Schema } from "effect";
import {
  parseCron,
  parseSchedule,
  scheduleEvent,
  ScheduleEvent,
  scheduleFires,
  ScheduleTrigger,
} from "./Schedule.ts";

const decode = Schema.decodeUnknownResult(ScheduleTrigger);

const trigger = (fields: Partial<typeof ScheduleTrigger.Encoded> = {}) =>
  Schema.decodeUnknownSync(ScheduleTrigger)({
    kind: "schedule",
    cron: "0 3 * * *",
    ...fields,
  });

const failureOf = (input: unknown): string => {
  const result = decode(input);
  expect(Result.isFailure(result)).toBe(true);
  return Result.isFailure(result) ? (result.failure.message.split("\n")[0] ?? "") : "";
};

describe("ScheduleTrigger", () => {
  it("accepts a 5- or 6-field cron expression and an optional IANA timezone", () => {
    expect(decode({ kind: "schedule", cron: " 0 3 * * * " })).toEqual(
      Result.succeed({ kind: "schedule", cron: "0 3 * * *" }),
    );
    expect(decode({ kind: "schedule", cron: "0 3 * * *", timezone: " Europe/Berlin " })).toEqual(
      Result.succeed({ kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" }),
    );
    expect(decode({ kind: "schedule", cron: "* * * * * *" })).toMatchObject({
      _tag: "Success",
    });
  });

  it("rejects an invalid cron expression or timezone with a clear message", () => {
    expect(failureOf({ kind: "schedule", cron: "not a cron" })).toMatch(
      /^invalid cron expression: /,
    );
    expect(failureOf({ kind: "schedule", cron: "0 3 * * *", timezone: "Mars/Olympus" })).toBe(
      "unknown timezone: Mars/Olympus (use an IANA name such as UTC or Europe/Berlin)",
    );
    expect(failureOf({ kind: "schedule", cron: "0 0 30 2 *" })).toMatch(
      /^invalid cron expression: no matching date/,
    );
    expect(failureOf({ kind: "schedule", cron: "" })).toBe("cron expression is required");
  });
});

describe("schedule helpers", () => {
  it("parses a trigger into an Effect Cron and matches its timezone", () => {
    const utc = parseSchedule(trigger());
    expect(Cron.match(utc, "2026-01-01T03:00:00.000Z")).toBe(true);
    expect(Cron.match(utc, "2026-01-01T02:00:00.000Z")).toBe(false);

    const berlin = parseSchedule(trigger({ timezone: "Europe/Berlin" }));
    // 03:00 in Europe/Berlin is 02:00Z in January.
    expect(Cron.match(berlin, "2026-01-01T02:00:00.000Z")).toBe(true);
    expect(Cron.match(berlin, "2026-01-01T03:00:00.000Z")).toBe(false);
  });

  it("reports the cron parser's message for an invalid expression", () => {
    expect(parseCron("bad")).toEqual(Result.fail("Invalid number of segments in cron expression"));
    expect(parseCron("0 3 * * *", "UTC")).toMatchObject({ _tag: "Success" });
  });

  it("lists the next fires after a fixed instant, in UTC and in a timezone", () => {
    const from = "2026-01-01T00:00:00.000Z";
    const fires = (fields: Partial<typeof ScheduleTrigger.Encoded>, count: number) =>
      scheduleFires(parseSchedule(trigger(fields)), from, count);
    expect(fires({}, 3)).toEqual([
      "2026-01-01T03:00:00.000Z",
      "2026-01-02T03:00:00.000Z",
      "2026-01-03T03:00:00.000Z",
    ]);
    expect(fires({ timezone: "Europe/Berlin" }, 2)).toEqual([
      "2026-01-01T02:00:00.000Z",
      "2026-01-02T02:00:00.000Z",
    ]);
    expect(fires({}, 0)).toEqual([]);
  });

  it("builds the schedule event with the default timezone filled in", () => {
    const scheduledFor = "2026-01-01T03:00:00.000Z";
    const event = scheduleEvent(trigger(), scheduledFor);
    expect(event).toEqual({
      source: "schedule",
      scheduledFor,
      cron: "0 3 * * *",
      timezone: "UTC",
    });
    expect(scheduleEvent(trigger({ timezone: "Europe/Berlin" }), scheduledFor).timezone).toBe(
      "Europe/Berlin",
    );
    expect(Schema.decodeUnknownSync(ScheduleEvent)(event)).toEqual(event);
  });
});
