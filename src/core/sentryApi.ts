/**
 * Sentry's REST API as the `sentry` trigger reads it: an issue and its latest
 * event, decoded down to the fields the filters and the run's event need.
 * One implementation over `HttpClient` serves both hosts (`fetchSentryApi`).
 */
import { Context, Duration, Effect, Layer, type Redacted, Schedule, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  ExceptionValues,
  OptionalText,
  type SentryEventFacts,
  sentryEventFacts,
  type SentryIssue,
} from "./triggers/sentryEvent.ts";

/** Sentry could not be reached, refused the request, or answered something unexpected. */
export class SentryApiError extends Schema.TaggedError<SentryApiError>()("SentryApiError", {
  message: Schema.String,
}) {}

export type SentryRequest = {
  /** e.g. `https://sentry.io`. */
  readonly baseUrl: string;
  readonly token: Redacted.Redacted<string>;
  /** A numeric issue id. */
  readonly issueId: string;
};

export type SentryApiShape = {
  readonly getIssue: (request: SentryRequest) => Effect.Effect<SentryIssue, SentryApiError>;
  readonly getLatestEvent: (
    request: SentryRequest,
  ) => Effect.Effect<SentryEventFacts, SentryApiError>;
};

export class SentryApi extends Context.Service<SentryApi, SentryApiShape>()("auto/SentryApi") {}

/** The longest one Sentry API call may take (the evaluation runs after the hook answered). */
export const SENTRY_API_TIMEOUT = Duration.seconds(10);

/** `GET /api/0/issues/:id/`; `count` is a string in Sentry's answers. */
const IssueResponse = Schema.Struct({
  id: Schema.String,
  shortId: Schema.String,
  title: Schema.String,
  culprit: OptionalText,
  permalink: OptionalText,
  level: Schema.String,
  count: Schema.Union([Schema.FiniteFromString, Schema.Finite]),
  project: Schema.Struct({ slug: Schema.String }),
});

/** An `exception` entry; every other entry type is skipped. */
const ExceptionEntry = Schema.Struct({
  type: Schema.Literal("exception"),
  data: Schema.Struct({ values: ExceptionValues }),
});
const OtherEntry = Schema.Struct({ type: Schema.String });

/** `GET /api/0/issues/:id/events/latest/`. */
const EventResponse = Schema.Struct({
  tags: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
  environment: OptionalText,
  release: Schema.optional(Schema.NullOr(Schema.Struct({ version: Schema.String }))),
  entries: Schema.Array(Schema.Union([ExceptionEntry, OtherEntry])),
});

const issueOf = (response: typeof IssueResponse.Type): SentryIssue => ({
  id: response.id,
  shortId: response.shortId,
  title: response.title,
  culprit: response.culprit ?? null,
  permalink: response.permalink ?? null,
  level: response.level,
  project: response.project.slug,
  count: response.count,
});

const eventOf = (response: typeof EventResponse.Type): SentryEventFacts =>
  sentryEventFacts({
    tags: response.tags.map(({ key, value }) => [key, value]),
    environment: response.environment,
    release: response.release?.version,
    // An `exception` entry whose data does not decode is read as an `OtherEntry`: skipped, not a failure.
    exceptions: response.entries.flatMap((entry) =>
      "data" in entry ? (entry.data.values ?? []) : [],
    ),
  });

const describeFailure =
  (path: string) =>
  (error: HttpClientError.HttpClientError | Schema.SchemaError): SentryApiError => {
    if (error._tag === "SchemaError") {
      return new SentryApiError({
        message: `unexpected answer from Sentry for ${path}: ${error.message}`,
      });
    }
    const reason = error.reason;
    return new SentryApiError({
      message:
        reason._tag === "StatusCodeError"
          ? `Sentry answered ${reason.response.status} for ${path}`
          : `cannot reach Sentry for ${path}: ${error.message}`,
    });
  };

/**
 * Both reads are GETs, so a rate limit (429) or a passing 5xx is tried again,
 * within the timeout; a `Retry-After` longer than a few seconds fails at once
 * with Sentry's status instead of waiting out the timeout.
 */
const RETRY_SCHEDULE = Schedule.exponential("200 millis").pipe(
  Schedule.while(HttpClient.retryAfterAtMost("3 seconds")),
);
const RETRIES = 2;

const make = Effect.gen(function* () {
  const http = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({ schedule: RETRY_SCHEDULE, times: RETRIES }),
    HttpClient.filterStatusOk,
  );

  const getJson = <A>(
    request: SentryRequest,
    path: string,
    schema: Schema.ConstraintDecoder<A>,
  ): Effect.Effect<A, SentryApiError> =>
    http
      .execute(
        HttpClientRequest.get(`${request.baseUrl.replace(/\/+$/, "")}/api/0${path}`).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken(request.token),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.mapError(describeFailure(path)),
        Effect.timeoutOrElse({
          duration: SENTRY_API_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new SentryApiError({
                message: `Sentry did not answer ${path} within ${Duration.format(SENTRY_API_TIMEOUT)}`,
              }),
            ),
        }),
      );

  const issuePath = (issueId: string) => `/issues/${encodeURIComponent(issueId)}/`;

  return SentryApi.of({
    getIssue: Effect.fn("SentryApi.getIssue")((request) =>
      getJson(request, issuePath(request.issueId), IssueResponse).pipe(Effect.map(issueOf)),
    ),
    getLatestEvent: Effect.fn("SentryApi.getLatestEvent")((request) =>
      getJson(request, `${issuePath(request.issueId)}events/latest/`, EventResponse).pipe(
        Effect.map(eventOf),
      ),
    ),
  });
});

/** Over any `HttpClient`. */
export const SentryApiLive: Layer.Layer<SentryApi, never, HttpClient.HttpClient> = Layer.effect(
  SentryApi,
  make,
);

/** Over the platform's `fetch`: what both hosts use. */
export const fetchSentryApi: Layer.Layer<SentryApi> = SentryApiLive.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const unavailable = () =>
  Effect.fail(new SentryApiError({ message: "no Sentry API in this environment" }));

/** For tests that never reach Sentry: every call fails, so none reaches the real one by accident. */
export const unavailableSentryApi: Layer.Layer<SentryApi> = Layer.succeed(
  SentryApi,
  SentryApi.of({ getIssue: unavailable, getLatestEvent: unavailable }),
);
