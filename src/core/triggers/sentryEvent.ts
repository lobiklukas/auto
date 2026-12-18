/**
 * A Sentry issue and one of its events, as the `sentry` trigger's filters and
 * the run's event read them, whichever way they arrived: from Sentry's API
 * (`sentryApi.ts`) or inline in an alert's webhook (`sentryWebhook.ts`).
 */
import { Schema } from "effect";

/** What the trigger needs of an issue. */
export type SentryIssue = {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly culprit: string | null;
  readonly permalink: string | null;
  readonly level: string;
  /** The project's slug. */
  readonly project: string;
  /** How many events the issue has seen. */
  readonly count: number;
};

/** What the trigger needs of one event of an issue. */
export type SentryEventFacts = {
  readonly environment: string | null;
  readonly release: string | null;
  readonly level: string | null;
  readonly tags: Readonly<Record<string, string>>;
  /** An exception's mechanism says `handled: false`, or the `handled` tag says `no`. */
  readonly unhandled: boolean;
};

/** A text field Sentry may leave out or send as null. */
export const OptionalText = Schema.optional(Schema.NullOr(Schema.String));

/** One value of an event's `exception`, down to whether its mechanism handled it. */
const ExceptionValue = Schema.Struct({
  mechanism: Schema.optional(
    Schema.NullOr(Schema.Struct({ handled: Schema.optional(Schema.NullOr(Schema.Boolean)) })),
  ),
});
type ExceptionValue = typeof ExceptionValue.Type;

/** An event's `exception.values`, in the API's event entries and in an alert's inline event. */
export const ExceptionValues = Schema.optional(Schema.NullOr(Schema.Array(ExceptionValue)));

/**
 * An event's facts from its parts. Sentry's API leaves `environment` and
 * `level` out of a stored event and has them only as tags, so the tags fill in.
 */
export const sentryEventFacts = (input: {
  readonly tags: ReadonlyArray<readonly [string, string]>;
  readonly environment?: string | null | undefined;
  readonly release?: string | null | undefined;
  readonly level?: string | null | undefined;
  readonly exceptions: ReadonlyArray<ExceptionValue>;
}): SentryEventFacts => {
  const tags = Object.fromEntries(input.tags);
  return {
    environment: input.environment ?? tags["environment"] ?? null,
    release: input.release ?? tags["release"] ?? null,
    level: input.level ?? tags["level"] ?? null,
    tags,
    unhandled:
      input.exceptions.some((value) => value.mechanism?.handled === false) ||
      tags["handled"] === "no",
  };
};
