import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { AutomationInput } from "./Automation.ts";
import {
  DEFAULT_NOTIFICATION_LIST_LIMIT,
  NotificationListLimit,
  NotificationPayload,
  NotificationRule,
  notificationPayload,
  notificationText,
  WebhookUrl,
} from "./Notification.ts";
import { testAutomation, testRun } from "./testing.ts";

const decodeInput = (input: unknown) => Schema.decodeUnknownResult(AutomationInput)(input);

describe("Notification", () => {
  it("decodes a rule whose on is omitted to both outcomes, and null to off", () => {
    expect(decodeInput({ name: "a", repo: "r", notify: { secret: "SLACK_WEBHOOK" } })).toEqual(
      Schema.decodeUnknownResult(AutomationInput)({
        name: "a",
        repo: "r",
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      }),
    );
    expect(decodeInput({ name: "a", repo: "r", notify: null })).toMatchObject({
      _tag: "Success",
      success: { notify: null },
    });
    const omitted = decodeInput({ name: "a", repo: "r" });
    expect(omitted._tag).toBe("Success");
    if (omitted._tag === "Success") expect(omitted.success.notify).toBeUndefined();
    expect(
      Schema.decodeUnknownResult(NotificationRule)({ secret: "S", on: ["failed"] }),
    ).toMatchObject({ _tag: "Success", success: { on: ["failed"] } });
  });

  it("rejects a notification rule with no outcomes", () => {
    const decoded = decodeInput({
      name: "a",
      repo: "r",
      notify: { secret: "SLACK_WEBHOOK", on: [] },
    });
    expect(decoded._tag).toBe("Failure");
    if (decoded._tag === "Failure") {
      expect(decoded.failure.message.split("\n")[0]).toBe(
        "notify on must list at least one outcome",
      );
    }
  });

  it("only accepts an http(s) webhook URL, trimming surrounding whitespace", () => {
    for (const url of [
      "https://hooks.slack.com/services/T/B/X",
      " http://localhost:8080/hook ",
      "https://example.com/hook?token=abc",
    ]) {
      expect(Schema.decodeUnknownResult(WebhookUrl)(url)._tag).toBe("Success");
    }
    for (const url of [
      "",
      "hooks.slack.com/services/T",
      "ftp://example.com/hook",
      "file:///tmp/x",
    ]) {
      const decoded = Schema.decodeUnknownResult(WebhookUrl)(url);
      expect(decoded._tag).toBe("Failure");
      if (decoded._tag === "Failure") {
        expect(decoded.failure.message.split("\n")[0]).toBe("webhook URL is not http(s)");
      }
    }
  });

  it("builds the Slack-compatible text and structured payload without the event", () => {
    const automation = testAutomation({
      name: "Nightly build",
      notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
    });
    const failed = testRun({
      id: "run_00000000000000000000000001",
      status: "failed",
      exitCode: 2,
      error: "tests failed",
      result: { ok: false, failed: ["lint"] },
    });
    expect(notificationText(failed, automation)).toBe(
      "auto: Nightly build failed — run_00000000000000000000000001: tests failed",
    );
    const payload = notificationPayload(failed, automation);
    expect(payload).toEqual({
      text: "auto: Nightly build failed — run_00000000000000000000000001: tests failed",
      automation: { id: automation.id, name: "Nightly build" },
      run: {
        id: failed.id,
        status: "failed",
        exitCode: 2,
        error: "tests failed",
        result: { ok: false, failed: ["lint"] },
        attempt: failed.attempt,
        finishedAt: failed.finishedAt,
      },
    });
    expect(Schema.decodeUnknownResult(NotificationPayload)(payload)._tag).toBe("Success");
    expect(Object.keys(payload)).not.toContain("event");
  });

  it("summarizes the result when there is no error, clipped to a short line", () => {
    const automation = testAutomation();
    const run = testRun({ status: "failed", error: null, result: { summary: "x".repeat(400) } });
    const text = notificationText(run, automation);
    expect(text).toContain("result {");
    expect(text.length).toBeLessThan(260);
    expect(text.endsWith("…")).toBe(true);
    const noResult = testRun({ status: "interrupted", error: null, result: null });
    expect(notificationText(noResult, automation)).toBe(
      `auto: ${automation.name} interrupted — ${noResult.id}`,
    );
  });

  it("accepts a list limit from 1 to 500, defaulting to 50", () => {
    expect(DEFAULT_NOTIFICATION_LIST_LIMIT).toBe(50);
    expect(Schema.decodeUnknownResult(NotificationListLimit)(1)._tag).toBe("Success");
    expect(Schema.decodeUnknownResult(NotificationListLimit)(500)._tag).toBe("Success");
    expect(Schema.decodeUnknownResult(NotificationListLimit)(0)._tag).toBe("Failure");
    expect(Schema.decodeUnknownResult(NotificationListLimit)(501)._tag).toBe("Failure");
  });
});
