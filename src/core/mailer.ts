/**
 * Sends an email through Resend's HTTP API, one implementation over
 * `HttpClient` for both hosts. Without an API key it is off, and says so.
 */
import { Context, Duration, Effect, Layer, Option, type Redacted, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { EmailMessage } from "./emails.ts";

/** The provider was not reached, did not answer in time, or refused the email. */
export class MailerError extends Schema.TaggedError<MailerError>()("MailerError", {
  message: Schema.String,
}) {}

export type MailerShape = {
  /** Whether emails can be sent at all; `send` fails when not. */
  readonly enabled: boolean;
  readonly send: (message: EmailMessage) => Effect.Effect<void, MailerError>;
};

export class Mailer extends Context.Service<Mailer, MailerShape>()("auto/Mailer") {}

export type ResendConfig = {
  readonly apiKey: Redacted.Redacted<string>;
  /** `auto <auto@example.com>`, on a domain verified with Resend. */
  readonly from: string;
};

const RESEND_URL = "https://api.resend.com/emails";
const EMAIL_TIMEOUT = Duration.seconds(10);

const make = Effect.fn("Mailer.make")(function* (config: ResendConfig) {
  const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const send = Effect.fn("Mailer.send")(function* (message: EmailMessage) {
    yield* HttpClientRequest.post(RESEND_URL).pipe(
      HttpClientRequest.bearerToken(config.apiKey),
      HttpClientRequest.bodyJson({ from: config.from, ...message, to: [message.to] }),
      Effect.flatMap(http.execute),
      Effect.asVoid,
      // The reason only: the request holds the API key, and the message a sign-in link.
      Effect.mapError(
        (error) =>
          new MailerError({
            message:
              error._tag === "HttpClientError" && error.reason._tag === "StatusCodeError"
                ? `Resend answered ${error.reason.response.status}`
                : `cannot reach Resend (${error._tag})`,
          }),
      ),
      Effect.timeoutOrElse({
        duration: EMAIL_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new MailerError({
              message: `Resend did not answer within ${Duration.format(EMAIL_TIMEOUT)}`,
            }),
          ),
      }),
    );
  });
  return Mailer.of({ enabled: true, send });
});

export const mailerOff: Layer.Layer<Mailer> = Layer.succeed(
  Mailer,
  Mailer.of({
    enabled: false,
    send: () => Effect.fail(new MailerError({ message: "the server sends no emails" })),
  }),
);

/** Over any `HttpClient`. */
export const resendMailer = (
  config: ResendConfig,
): Layer.Layer<Mailer, never, HttpClient.HttpClient> => Layer.effect(Mailer, make(config));

/** Over the platform's `fetch`: what both hosts use. */
export const fetchMailer = (config: Option.Option<ResendConfig>): Layer.Layer<Mailer> =>
  Option.match(config, {
    onNone: () => mailerOff,
    onSome: (resend) => resendMailer(resend).pipe(Layer.provide(FetchHttpClient.layer)),
  });
