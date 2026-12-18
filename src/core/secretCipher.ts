/**
 * Encrypts secret values at rest. The Web Crypto implementation (AES-256-GCM,
 * a fresh 96-bit IV per value) runs on Workers and Bun alike.
 */
import { Context, Effect, Layer, Redacted, Result, Schema } from "effect";
import * as Base64 from "effect/encoding/Base64";
import { messageOf } from "./errorMessage.ts";

export class SecretCipherError extends Schema.TaggedError<SecretCipherError>()(
  "SecretCipherError",
  { message: Schema.String },
) {}

/** Ciphertext and IV, both base64. */
export type SealedValue = { readonly ciphertext: string; readonly iv: string };

/** Plaintext is `Redacted` on both sides; only the cipher reads or makes the raw value. */
export type SecretCipherShape = {
  readonly encrypt: (
    plaintext: Redacted.Redacted<string>,
  ) => Effect.Effect<SealedValue, SecretCipherError>;
  readonly decrypt: (
    sealed: SealedValue,
  ) => Effect.Effect<Redacted.Redacted<string>, SecretCipherError>;
};

export class SecretCipher extends Context.Service<SecretCipher, SecretCipherShape>()(
  "auto/SecretCipher",
) {}

const KEY_BYTES = 32;
const IV_BYTES = 12;

const decodeBase64 = (value: string, what: string): Effect.Effect<Uint8Array, SecretCipherError> =>
  Result.match(Base64.decode(value), {
    onSuccess: (bytes) => Effect.succeed(bytes),
    onFailure: () => Effect.fail(new SecretCipherError({ message: `${what} is not valid base64` })),
  });

/** Copies into a fresh ArrayBuffer-backed view, the only kind Web Crypto accepts. */
const toBuffer = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
};

/** AES-256-GCM over Web Crypto with `keyBase64` (32 bytes, base64; `AUTO_SECRET_KEY`). */
export const webCryptoSecretCipher = (
  keyBase64: Redacted.Redacted<string>,
): Layer.Layer<SecretCipher, SecretCipherError> =>
  Layer.effect(
    SecretCipher,
    Effect.gen(function* () {
      const raw = yield* decodeBase64(Redacted.value(keyBase64).trim(), "AUTO_SECRET_KEY");
      if (raw.byteLength !== KEY_BYTES) {
        return yield* new SecretCipherError({
          message: `AUTO_SECRET_KEY must be ${KEY_BYTES} bytes (base64), got ${raw.byteLength}`,
        });
      }
      const key = yield* Effect.tryPromise({
        try: () =>
          globalThis.crypto.subtle.importKey("raw", toBuffer(raw), "AES-GCM", false, [
            "encrypt",
            "decrypt",
          ]),
        catch: (cause) =>
          new SecretCipherError({ message: `invalid AUTO_SECRET_KEY: ${messageOf(cause)}` }),
      });

      const encrypt = Effect.fn("SecretCipher.encrypt")(function* (
        plaintext: Redacted.Redacted<string>,
      ) {
        // The IV must come from a CSPRNG, which Effect's Random is not.
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(IV_BYTES)));
        const sealed = yield* Effect.tryPromise({
          try: () =>
            globalThis.crypto.subtle.encrypt(
              { name: "AES-GCM", iv },
              key,
              toBuffer(new TextEncoder().encode(Redacted.value(plaintext))),
            ),
          catch: (cause) =>
            new SecretCipherError({ message: `encryption failed: ${messageOf(cause)}` }),
        });
        return { ciphertext: Base64.encode(new Uint8Array(sealed)), iv: Base64.encode(iv) };
      });

      const decrypt = Effect.fn("SecretCipher.decrypt")(function* (sealed: SealedValue) {
        const iv = yield* decodeBase64(sealed.iv, "iv");
        const ciphertext = yield* decodeBase64(sealed.ciphertext, "ciphertext");
        const plain = yield* Effect.tryPromise({
          try: () =>
            globalThis.crypto.subtle.decrypt(
              { name: "AES-GCM", iv: toBuffer(iv) },
              key,
              toBuffer(ciphertext),
            ),
          catch: () =>
            new SecretCipherError({
              message: "decryption failed (wrong AUTO_SECRET_KEY or corrupted value)",
            }),
        });
        return Redacted.make(new TextDecoder().decode(plain));
      });

      return SecretCipher.of({ encrypt, decrypt });
    }),
  );

/** Used when `AUTO_SECRET_KEY` is unset: every operation fails with a clear message. */
export const unconfiguredSecretCipher: Layer.Layer<SecretCipher> = Layer.succeed(
  SecretCipher,
  SecretCipher.of({
    encrypt: () =>
      Effect.fail(new SecretCipherError({ message: "AUTO_SECRET_KEY is not set on the server" })),
    decrypt: () =>
      Effect.fail(new SecretCipherError({ message: "AUTO_SECRET_KEY is not set on the server" })),
  }),
);
