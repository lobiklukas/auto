/**
 * Posts a notification's JSON body to a webhook URL (e.g. a Slack incoming
 * webhook). One implementation over `HttpClient` serves both hosts
 * (`fetchNotificationSender`); tests use a stand-in or `unavailableNotificationSender`.
 */
import { Context, Duration, Effect, Layer, Redacted, Schedule, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { NotificationPayload } from "../domain/Notification.ts";

/** The webhook could not be reached, refused the request, or answered a non-2xx status. */
export class NotificationSenderError extends Schema.TaggedError<NotificationSenderError>()(
  "NotificationSenderError",
  { message: Schema.String },
) {}

export type NotificationSend = {
  readonly url: Redacted.Redacted<string>;
  readonly payload: NotificationPayload;
};

export type NotificationSenderShape = {
  readonly send: (input: NotificationSend) => Effect.Effect<void, NotificationSenderError>;
};

export class NotificationSender extends Context.Service<
  NotificationSender,
  NotificationSenderShape
>()("auto/NotificationSender") {}

/** The longest one notification POST may take, retries included. */
export const NOTIFICATION_TIMEOUT = Duration.seconds(10);

/**
 * A notification POST is not idempotent: retrying a transient error or 5xx can
 * deliver the same notification twice. That at-least-once delivery is accepted
 * (a duplicate Slack post is preferable to a missed failure), and the attempt
 * is recorded `sent` once any try succeeds.
 */
const RETRY_SCHEDULE = Schedule.exponential("500 millis").pipe(
  Schedule.jittered,
  Schedule.while(HttpClient.retryAfterAtMost("3 seconds")),
);
const RETRIES = 2;

/**
 * The webhook URL is a secret, so no raw client error message (which renders
 * the request URL) reaches the recorded reason: only the status or reason tag.
 */
const describeFailure = (
  error: HttpClientError.HttpClientError | HttpBody.HttpBodyError,
): NotificationSenderError =>
  error._tag === "HttpBodyError"
    ? new NotificationSenderError({ message: "cannot encode the notification" })
    : error.reason._tag === "StatusCodeError"
      ? new NotificationSenderError({
          message: `notification webhook answered ${error.reason.response.status}`,
        })
      : new NotificationSenderError({
          message: `cannot reach the notification webhook (${error.reason._tag})`,
        });

const make = Effect.gen(function* () {
  const http = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({ schedule: RETRY_SCHEDULE, times: RETRIES }),
    HttpClient.filterStatusOk,
  );

  const send = Effect.fn("NotificationSender.send")(function* (input: NotificationSend) {
    const request = yield* HttpClientRequest.bodyJson(
      HttpClientRequest.setHeader(
        HttpClientRequest.post(Redacted.value(input.url)),
        "content-type",
        "application/json",
      ),
      input.payload,
    ).pipe(Effect.mapError(describeFailure));
    yield* http.execute(request).pipe(
      Effect.asVoid,
      Effect.mapError(describeFailure),
      Effect.timeoutOrElse({
        duration: NOTIFICATION_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new NotificationSenderError({
              message: `notification webhook did not answer within ${Duration.format(NOTIFICATION_TIMEOUT)}`,
            }),
          ),
      }),
    );
  });

  return NotificationSender.of({ send });
});

/** Over any `HttpClient`. */
export const NotificationSenderLive: Layer.Layer<NotificationSender, never, HttpClient.HttpClient> =
  Layer.effect(NotificationSender, make);

/** Over the platform's `fetch`: what both hosts use. */
export const fetchNotificationSender: Layer.Layer<NotificationSender> = NotificationSenderLive.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const unavailable = () =>
  Effect.fail(
    new NotificationSenderError({ message: "no notification sender in this environment" }),
  );

/** For tests that never post a notification: every send fails, so none reaches a real webhook. */
export const unavailableNotificationSender: Layer.Layer<NotificationSender> = Layer.succeed(
  NotificationSender,
  NotificationSender.of({ send: unavailable }),
);
