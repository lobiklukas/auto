/**
 * Sentry's webhook signature: `Sentry-Hook-Signature` is the hex HMAC-SHA256
 * of the raw request body, keyed with the integration's client secret. Pure
 * Web Crypto, so the server's Sentry trigger verifies with the same code the
 * CLI signs with.
 */
import { Effect, Schema } from "effect";
import * as Hex from "effect/encoding/Hex";
import { constantTimeEqual } from "../constantTime.ts";

export const SENTRY_SIGNATURE_HEADER = "sentry-hook-signature";
export const SENTRY_RESOURCE_HEADER = "sentry-hook-resource";
export const SENTRY_TIMESTAMP_HEADER = "sentry-hook-timestamp";

const encoder = new TextEncoder();

/** Web Crypto refused the client secret as an HMAC key (it refuses an empty one). */
export class SentrySigningError extends Schema.TaggedError<SentrySigningError>()(
  "SentrySigningError",
  { message: Schema.String },
) {}

/** The hex HMAC-SHA256 of `body` with `clientSecret`. */
export const signSentryBody = (
  clientSecret: string,
  body: string,
): Effect.Effect<string, SentrySigningError> =>
  Effect.tryPromise({
    try: async () => {
      const key = await globalThis.crypto.subtle.importKey(
        "raw",
        encoder.encode(clientSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(body));
      return Hex.encode(new Uint8Array(signature));
    },
    catch: (cause) =>
      new SentrySigningError({
        message: `cannot sign with this client secret: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

/**
 * Whether `signature` is the body's signature with `clientSecret`, compared in
 * constant time. A secret that cannot sign verifies nothing.
 */
export const verifySentrySignature = (
  clientSecret: string,
  body: string,
  signature: string,
): Effect.Effect<boolean> =>
  signSentryBody(clientSecret, body).pipe(
    Effect.map((expected) => constantTimeEqual(signature.trim().toLowerCase(), expected)),
    Effect.orElseSucceed(() => false),
  );
