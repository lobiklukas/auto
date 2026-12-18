/** The core services over memory stores and a fixed-key cipher, for tests. */
import { Layer } from "effect";
import * as Base64 from "effect/encoding/Base64";
import { coreLive, memoryInfrastructure } from "./app.ts";
import { DEFAULT_LEASE_MS } from "./runQueue.ts";
import { webCryptoSecretCipher } from "./secretCipher.ts";

export const TEST_SECRET_KEY = Base64.encode(new Uint8Array(32).fill(7));

/** Core services plus the stores, so tests can look underneath them. */
export const testCore = (options: { readonly leaseMs?: number } = {}) =>
  coreLive.pipe(
    Layer.provideMerge(
      memoryInfrastructure({
        cipher: webCryptoSecretCipher(TEST_SECRET_KEY).pipe(Layer.orDie),
        leaseMs: options.leaseMs ?? DEFAULT_LEASE_MS,
      }),
    ),
  );
