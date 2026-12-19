/**
 * How an automation's hook (`POST /hooks/:id`) is verified and turned into a
 * run. Tagged on `kind`; secrets are referenced by name.
 */
import { Effect, Schema } from "effect";
import { ScheduleTrigger } from "./Schedule.ts";
import { SecretName } from "./Secret.ts";

export const TriggerKind = Schema.Literals(["http", "sentry", "schedule"]);
export type TriggerKind = typeof TriggerKind.Type;

/** The header an `http` hook's token may come in, instead of `?token=`. */
export const TOKEN_HEADER = "x-auto-token";

/** When `tokenSecret` is set, the request needs `?token=` or the `X-Auto-Token` header. */
export const HttpTrigger = Schema.Struct({
  kind: Schema.Literal("http"),
  tokenSecret: Schema.optional(SecretName),
});
export type HttpTrigger = typeof HttpTrigger.Type;

export const SentryIssueEvent = Schema.Literals(["created", "regression"]);
export type SentryIssueEvent = typeof SentryIssueEvent.Type;

export const SentryLevel = Schema.Literals(["debug", "info", "warning", "error", "fatal"]);
export type SentryLevel = typeof SentryLevel.Type;

/** A `minEvents` filter: the issue has seen at least this many events. */
export const MinEvents = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)));

export const SentryFilters = Schema.Struct({
  /** `regression` = `issue.unresolved` of a regressed issue (substatus `regressed`). */
  on: Schema.Array(SentryIssueEvent).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<SentryIssueEvent>>(["created"])),
  ),
  /** Globs, e.g. `pat-*`. */
  projects: Schema.optional(Schema.Array(Schema.String)),
  environments: Schema.optional(Schema.Array(Schema.String)),
  /** All keys must match, any value per key. */
  tags: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  levels: Schema.optional(Schema.Array(SentryLevel)),
  unhandledOnly: Schema.optional(Schema.Boolean),
  minEvents: Schema.optional(MinEvents),
});
export type SentryFilters = typeof SentryFilters.Type;

export const DEFAULT_SENTRY_BASE_URL = "https://sentry.io";

/** An http(s) origin, with an optional path: `http:` is allowed for a self-hosted Sentry on a private network. */
const SENTRY_BASE_URL_PATTERN = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/;

/** Where Sentry's API is, e.g. `https://de.sentry.io` or a self-hosted Sentry. */
export const SentryBaseUrl = Schema.Trim.pipe(
  Schema.check(
    Schema.isPattern(SENTRY_BASE_URL_PATTERN, {
      message: "baseUrl must be an http(s) URL, e.g. https://sentry.io",
    }),
  ),
);

export const SentryTrigger = Schema.Struct({
  kind: Schema.Literal("sentry"),
  /** The Internal Integration's client secret: verifies `Sentry-Hook-Signature`. */
  clientSecret: SecretName,
  /** A Sentry API token: reads the latest event for the filters. */
  authToken: SecretName,
  /** Default `https://sentry.io`. */
  baseUrl: Schema.optional(SentryBaseUrl),
  filters: SentryFilters,
});
export type SentryTrigger = typeof SentryTrigger.Type;

/** The event a `sentry` trigger hands to its run (`AUTO_EVENT`): one Sentry issue. */
export const SentryEvent = Schema.Struct({
  source: Schema.Literal("sentry"),
  issueId: Schema.String,
  shortId: Schema.String,
  /** The project's slug. */
  project: Schema.String,
  /** The issue's page in Sentry. */
  url: Schema.NullOr(Schema.String),
  environment: Schema.NullOr(Schema.String),
  release: Schema.NullOr(Schema.String),
  tags: Schema.Record(Schema.String, Schema.String),
  title: Schema.String,
  culprit: Schema.NullOr(Schema.String),
  level: Schema.String,
});
export type SentryEvent = typeof SentryEvent.Type;

export const Trigger = Schema.Union([HttpTrigger, SentryTrigger, ScheduleTrigger]);
export type Trigger = typeof Trigger.Type;

export const DEFAULT_TRIGGER: Trigger = { kind: "http" };

/** The secret names a trigger reads, so they can be validated and reported as used. */
export const triggerSecretNames = (trigger: Trigger): ReadonlyArray<SecretName> => {
  switch (trigger.kind) {
    case "http":
      return trigger.tokenSecret === undefined ? [] : [trigger.tokenSecret];
    case "sentry":
      return [trigger.clientSecret, trigger.authToken];
    case "schedule":
      return [];
  }
};
