import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { createHmac } from "node:crypto";
import { signSentryBody, verifySentrySignature } from "./sentrySignature.ts";

const SECRET = "sentry-client-secret";
const BODY = '{"action":"created","data":{"issue":{"id":"42"}}}';

describe("sentrySignature", () => {
  it.effect("signs the raw body as Sentry does (hex HMAC-SHA256 with the client secret)", () =>
    Effect.gen(function* () {
      const expected = createHmac("sha256", SECRET).update(BODY, "utf8").digest("hex");
      assert.strictEqual(yield* signSentryBody(SECRET, BODY), expected);
    }),
  );

  it.effect("verifies its own signature and rejects another body, secret or signature", () =>
    Effect.gen(function* () {
      const signature = yield* signSentryBody(SECRET, BODY);
      assert.isTrue(yield* verifySentrySignature(SECRET, BODY, signature));
      assert.isTrue(yield* verifySentrySignature(SECRET, BODY, signature.toUpperCase()));
      assert.isFalse(yield* verifySentrySignature(SECRET, `${BODY} `, signature));
      assert.isFalse(yield* verifySentrySignature("other-secret", BODY, signature));
      assert.isFalse(yield* verifySentrySignature(SECRET, BODY, ""));
    }),
  );

  it.effect("an empty client secret signs nothing and verifies nothing", () =>
    Effect.gen(function* () {
      const signed = yield* Effect.flip(signSentryBody("", BODY));
      assert.strictEqual(signed._tag, "SentrySigningError");
      assert.isFalse(yield* verifySentrySignature("", BODY, "00"));
    }),
  );
});
