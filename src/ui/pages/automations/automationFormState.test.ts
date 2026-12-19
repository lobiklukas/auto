import { describe, expect, it } from "@effect/vitest";
import { Option, Result } from "effect";
import type { Automation } from "../../../domain/Automation.ts";
import { testAutomation } from "../../../domain/testing.ts";
import type { SentryFilters } from "../../../domain/Trigger.ts";
import {
  AutomationValidation,
  automationInputOf,
  emptyForm,
  emptyRows,
  type FormRows,
  formOf,
  rowErrors,
  schedulePreview,
  splitList,
} from "./automationFormState.ts";

const sentryAutomation = (filters: Partial<SentryFilters>): Automation =>
  testAutomation({
    ref: "develop",
    secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }],
    trigger: {
      kind: "sentry",
      clientSecret: "SENTRY_CLIENT_SECRET",
      authToken: "SENTRY_AUTH_TOKEN",
      baseUrl: "https://de.sentry.io",
      filters: { on: ["created", "regression"], ...filters },
    },
  });

/** The automation the form gives back after it was filled in with `automation`. */
const roundTrip = (automation: Automation) => {
  const { form, rows } = formOf(automation);
  return automationInputOf(form.values, rows);
};

const fieldsOf = ({ id: _id, createdAt: _c, updatedAt: _u, ...fields }: Automation) => fields;

describe("automationFormState", () => {
  it("fills the form with an automation and gives back the same automation", () => {
    const automations = [
      testAutomation(),
      sentryAutomation({
        projects: ["pat-*"],
        environments: ["ci", "ci-v2"],
        tags: { branch: ["main", "next"], service: ["api"] },
        levels: ["error"],
        unhandledOnly: true,
        minEvents: 3,
      }),
      // Set but empty: each matches nothing, and must not come back as "any".
      sentryAutomation({ projects: [], environments: [], levels: [], tags: { branch: [] } }),
      sentryAutomation({ on: [] }),
      testAutomation({
        trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
      }),
      testAutomation({ trigger: { kind: "schedule", cron: "15 4 * * 1" } }),
    ];
    for (const automation of automations) {
      expect(roundTrip(automation)).toEqual(Result.succeed(fieldsOf(automation)));
    }
  });

  it("round-trips the notification rule, and clears it when no secret is chosen", () => {
    const notified = testAutomation({
      notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
    });
    expect(roundTrip(notified)).toEqual(Result.succeed(fieldsOf(notified)));
    expect(roundTrip(testAutomation({ notify: null }))).toEqual(
      Result.succeed(fieldsOf(testAutomation({ notify: null }))),
    );
    const { form, rows } = formOf(notified);
    expect(form.values.notifySecret).toBe("SLACK_WEBHOOK");
    expect(rows.notifyOn).toEqual(["failed", "interrupted"]);
    expect(automationInputOf({ ...form.values, notifySecret: "" }, rows)).toEqual(
      Result.map(automationInputOf(form.values, rows), (input) => ({ ...input, notify: null })),
    );
    const noOutcomes = automationInputOf(form.values, { ...rows, notifyOn: [] });
    expect(noOutcomes._tag).toBe("Failure");
    if (noOutcomes._tag === "Failure") {
      expect(noOutcomes.failure).toMatch(/^notify on must list at least one outcome/);
    }
  });

  it("round-trips a schedule trigger and clears its fields when another kind is chosen", () => {
    const scheduled = testAutomation({
      trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
    });
    const { form, rows } = formOf(scheduled);
    expect([form.values.cron, form.values.timezone]).toEqual(["0 3 * * *", "Europe/Berlin"]);
    expect(automationInputOf({ ...form.values, trigger: "http" }, rows)).toEqual(
      Result.succeed({ ...fieldsOf(scheduled), trigger: { kind: "http" } }),
    );
    const blankTimezone = automationInputOf({ ...form.values, timezone: "  " }, rows);
    expect(blankTimezone).toEqual(
      Result.succeed({
        ...fieldsOf(scheduled),
        trigger: { kind: "schedule", cron: "0 3 * * *" },
      }),
    );
  });

  it("validates cron and timezone only while the schedule trigger is selected", () => {
    const schedule = { ...emptyForm().values, name: "n", repo: "r", trigger: "schedule" };
    const missing = AutomationValidation.validate(
      AutomationValidation.submit(AutomationValidation.init(schedule)),
    );
    expect(missing.fields.cron).toMatchObject({
      _tag: "Invalid",
      errors: ["Cron expression is required"],
    });
    const invalid = AutomationValidation.validate(
      AutomationValidation.submit(
        AutomationValidation.init({ ...schedule, cron: "bad", timezone: "Nope/Nope" }),
      ),
    );
    expect(invalid.fields.cron).toMatchObject({ _tag: "Invalid" });
    expect(invalid.fields.timezone).toMatchObject({ _tag: "Invalid" });

    const http = AutomationValidation.validate(
      AutomationValidation.init({
        ...schedule,
        trigger: "http",
        cron: "bad",
        timezone: "Nope/Nope",
      }),
    );
    expect(Option.isSome(http.value)).toBe(true);
  });

  it("previews the next fires of the schedule fields, or why they are invalid", () => {
    const from = "2026-01-01T00:00:00.000Z";
    expect(schedulePreview({ cron: "0 3 * * *", timezone: "" }, from, 3)).toEqual(
      Result.succeed([
        "2026-01-01T03:00:00.000Z",
        "2026-01-02T03:00:00.000Z",
        "2026-01-03T03:00:00.000Z",
      ]),
    );
    expect(schedulePreview({ cron: "bad", timezone: "" }, from)).toEqual(
      Result.fail("Invalid schedule: Invalid number of segments in cron expression"),
    );
  });

  it("leaves a list filter out until it is set, whatever its text holds", () => {
    const values = {
      ...emptyForm().values,
      name: "n",
      repo: "r",
      trigger: "sentry",
      clientSecret: "C",
      authToken: "T",
      projects: "pat-*",
    };
    const trigger = (setFilters: FormRows["setFilters"]) =>
      Result.map(
        automationInputOf(values, { ...emptyRows(), setFilters }),
        (input) => input.trigger,
      );
    expect(trigger([])).toEqual(
      Result.succeed({
        kind: "sentry",
        clientSecret: "C",
        authToken: "T",
        filters: { on: ["created"] },
      }),
    );
    expect(trigger(["projects", "levels"])).toMatchObject(
      Result.succeed({ filters: { on: ["created"], projects: ["pat-*"], levels: [] } }),
    );
  });

  it("finds each row's problem, by the id of its input", () => {
    const values = { ...emptyForm().values, name: "n", repo: "r", trigger: "sentry" };
    const rows = {
      ...emptyRows(),
      env: [
        { id: "row-0", key: "", value: "v" },
        { id: "row-1", key: "A", value: "1" },
        { id: "row-2", key: "A", value: "2" },
        { id: "row-3", key: "1BAD", value: "" },
        { id: "row-4", key: "", value: "" },
      ],
      bindings: [{ secret: "GH_TOKEN", env: "no good" }],
      tags: [
        { id: "row-5", key: "", value: "main" },
        { id: "row-6", key: "branch", value: "" },
      ],
    };
    expect(Object.fromEntries(rowErrors(values, rows))).toEqual({
      "row-0-key": "Name the variable",
      "row-2-key": "Declared twice",
      "row-3-key": "Use letters, digits and underscores, not starting with a digit",
      "secret-GH_TOKEN-env": "Use letters, digits and underscores, not starting with a digit",
      "row-5-key": "Name the tag",
    });
    // The form shows these on their inputs; past them the domain decoder still refuses.
    const refused = automationInputOf(values, rows);
    expect(Result.isFailure(refused) && refused.failure).toMatch(/^an env variable name is /);
    // An http trigger has no tag filters to check.
    expect(rowErrors({ ...values, trigger: "http" }, { ...emptyRows(), tags: rows.tags })).toEqual(
      new Map(),
    );
  });

  it("splits lists on commas and newlines", () => {
    expect(splitList("pat-*, simo\nsimo-backend,,")).toEqual(["pat-*", "simo", "simo-backend"]);
  });
});
