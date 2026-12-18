/**
 * What a Sentry webhook asks for, read from its `Sentry-Hook-Resource` header
 * and its body: a new or regressed issue, an alert rule's event (carried
 * inline), or nothing the trigger acts on, with the reason.
 */
import { Data, Option, Schema } from "effect";
import type { SentryIssueEvent } from "../../domain/Trigger.ts";
import {
  ExceptionValues,
  OptionalText,
  type SentryEventFacts,
  sentryEventFacts,
} from "./sentryEvent.ts";

export type SentryWebhook = Data.TaggedEnum<{
  /** `issue.created` (on `created`) or `issue.unresolved` of a regressed issue (on `regression`). */
  Issue: { readonly issueId: string; readonly on: SentryIssueEvent };
  /** An alert rule fired for this event of the issue. */
  EventAlert: { readonly issueId: string; readonly event: SentryEventFacts };
  Skipped: { readonly reason: string };
}>;
export const SentryWebhook = Data.taggedEnum<SentryWebhook>();

const IssueId = Schema.Union([Schema.String, Schema.Int]);

/** `substatus` tells a regression (`regressed`) from an issue someone unresolved by hand (`ongoing`). */
const IssueBody = Schema.Struct({
  action: Schema.String,
  data: Schema.Struct({ issue: Schema.Struct({ id: IssueId, substatus: OptionalText }) }),
});

const EventAlertBody = Schema.Struct({
  data: Schema.Struct({
    event: Schema.Struct({
      issue_id: IssueId,
      tags: Schema.optional(
        Schema.NullOr(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
      ),
      environment: OptionalText,
      release: OptionalText,
      level: OptionalText,
      exception: Schema.optional(Schema.NullOr(Schema.Struct({ values: ExceptionValues }))),
    }),
  }),
});

/** Sentry's issue ids are numbers; anything else is not put into an API path. */
const issueIdOf = (id: string | number): string | null => {
  const text = String(id);
  return /^\d+$/.test(text) ? text : null;
};

const skipped = (reason: string) => SentryWebhook.Skipped({ reason });

const classifyIssue = (body: unknown): SentryWebhook =>
  Option.match(Schema.decodeUnknownOption(IssueBody)(body), {
    onNone: () => skipped("the body is not a Sentry issue webhook"),
    onSome: ({ action, data: { issue } }) => {
      const issueId = issueIdOf(issue.id);
      if (issueId === null) return skipped(`issue id "${issue.id}" is not a Sentry issue id`);
      switch (action) {
        case "created":
          return SentryWebhook.Issue({ issueId, on: "created" });
        case "unresolved":
          return issue.substatus === "regressed"
            ? SentryWebhook.Issue({ issueId, on: "regression" })
            : skipped(
                `issue unresolved with substatus ${issue.substatus ?? "(none)"} is not a regression`,
              );
        default:
          return skipped(`issue action "${action}" is not handled (only created and unresolved)`);
      }
    },
  });

const classifyEventAlert = (body: unknown): SentryWebhook =>
  Option.match(Schema.decodeUnknownOption(EventAlertBody)(body), {
    onNone: () => skipped("the body is not a Sentry event_alert webhook"),
    onSome: ({ data: { event } }) => {
      const issueId = issueIdOf(event.issue_id);
      if (issueId === null) return skipped(`issue id "${event.issue_id}" is not a Sentry issue id`);
      return SentryWebhook.EventAlert({
        issueId,
        event: sentryEventFacts({
          tags: event.tags ?? [],
          environment: event.environment,
          release: event.release,
          level: event.level,
          exceptions: event.exception?.values ?? [],
        }),
      });
    },
  });

/** `resource` is the `Sentry-Hook-Resource` header. */
export const classifySentryWebhook = (
  resource: string | undefined,
  body: unknown,
): SentryWebhook => {
  switch (resource) {
    case "issue":
      return classifyIssue(body);
    case "event_alert":
      return classifyEventAlert(body);
    case undefined:
      return skipped("no Sentry-Hook-Resource header");
    default:
      return skipped(`Sentry "${resource}" webhooks are not handled (only issue and event_alert)`);
  }
};
