import { describe, expect, it } from "@effect/vitest";
import eventAlert from "./fixtures/sentry-webhook-event-alert.json" with { type: "json" };
import issueCreated from "./fixtures/sentry-webhook-issue-created.json" with { type: "json" };
import { classifySentryWebhook, SentryWebhook } from "./sentryWebhook.ts";

const withAction = (action: string) => ({ ...issueCreated, action });
const unresolved = (substatus?: string) => ({
  ...issueCreated,
  action: "unresolved",
  data: { issue: { ...issueCreated.data.issue, substatus } },
});

describe("classifySentryWebhook", () => {
  it("reads issue.created as created, and issue.unresolved of a regressed issue as a regression", () => {
    expect(classifySentryWebhook("issue", issueCreated)).toEqual(
      SentryWebhook.Issue({ issueId: "7904415565", on: "created" }),
    );
    expect(classifySentryWebhook("issue", unresolved("regressed"))).toEqual(
      SentryWebhook.Issue({ issueId: "7904415565", on: "regression" }),
    );
  });

  it("skips an issue someone unresolved by hand", () => {
    expect(classifySentryWebhook("issue", unresolved("ongoing"))).toEqual(
      SentryWebhook.Skipped({
        reason: "issue unresolved with substatus ongoing is not a regression",
      }),
    );
    expect(classifySentryWebhook("issue", unresolved())).toEqual(
      SentryWebhook.Skipped({
        reason: "issue unresolved with substatus (none) is not a regression",
      }),
    );
  });

  it("reads an alert rule's event_alert with its event inline", () => {
    expect(classifySentryWebhook("event_alert", eventAlert)).toEqual(
      SentryWebhook.EventAlert({
        issueId: "7904415565",
        event: {
          environment: "ci-v2",
          release: "ed5e9f4a1e6847ab73f5bb02af0ca7b0241d3784",
          level: "error",
          tags: {
            branch: "MOB-00000-new-pat",
            environment: "ci-v2",
            handled: "no",
            level: "error",
            mechanism: "auto.http.nestjs.global_filter",
            release: "ed5e9f4a1e6847ab73f5bb02af0ca7b0241d3784",
            service: "context-manager",
          },
          unhandled: true,
        },
      }),
    );
  });

  it("skips every other resource and action, and bodies that are not webhooks, with a reason", () => {
    const reasons = [
      classifySentryWebhook("issue", withAction("resolved")),
      classifySentryWebhook("issue", withAction("assigned")),
      classifySentryWebhook("installation", { action: "created", data: {} }),
      classifySentryWebhook("metric_alert", {}),
      classifySentryWebhook(undefined, issueCreated),
      classifySentryWebhook("issue", { action: "created" }),
      classifySentryWebhook("event_alert", issueCreated),
      classifySentryWebhook("issue", { action: "created", data: { issue: { id: "../users" } } }),
    ].map((webhook) => (webhook._tag === "Skipped" ? webhook.reason : webhook._tag));
    expect(reasons).toEqual([
      'issue action "resolved" is not handled (only created and unresolved)',
      'issue action "assigned" is not handled (only created and unresolved)',
      'Sentry "installation" webhooks are not handled (only issue and event_alert)',
      'Sentry "metric_alert" webhooks are not handled (only issue and event_alert)',
      "no Sentry-Hook-Resource header",
      "the body is not a Sentry issue webhook",
      "the body is not a Sentry event_alert webhook",
      'issue id "../users" is not a Sentry issue id',
    ]);
  });
});
