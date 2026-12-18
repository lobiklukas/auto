import { Clock, Effect, Random } from "effect";
import { AutomationId, DeliveryId, RunId, SecretId } from "../domain/Ids.ts";

/**
 * The repository's id shape: Crockford base32 (no `i`, `l`, `o`, `u`) with ten
 * characters of millisecond timestamp and sixteen of randomness. Sortable,
 * unique, and safe as a URL segment or a directory name.
 */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const TIME_CHARS = 10;
const RANDOM_CHARS = 4;
const RANDOM_CHUNKS = 4;

const encode = (value: number, chars: number): string => {
  let remaining = value;
  const out: string[] = [];
  for (let index = 0; index < chars; index += 1) {
    out.unshift(ALPHABET.charAt(remaining % ALPHABET.length));
    remaining = Math.floor(remaining / ALPHABET.length);
  }
  return out.join("");
};

const mint = (prefix: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const millis = yield* Clock.currentTimeMillis;
    const random: string[] = [];
    for (let index = 0; index < RANDOM_CHUNKS; index += 1) {
      const chunk = yield* Random.nextIntBetween(0, ALPHABET.length ** RANDOM_CHARS, {
        halfOpen: true,
      });
      random.push(encode(chunk, RANDOM_CHARS));
    }
    return `${prefix}${encode(millis, TIME_CHARS)}${random.join("")}`;
  });

export const mintAutomationId: Effect.Effect<AutomationId> = mint("aut_").pipe(
  Effect.map((id) => AutomationId.make(id)),
);

export const mintRunId: Effect.Effect<RunId> = mint("run_").pipe(
  Effect.map((id) => RunId.make(id)),
);

export const mintSecretId: Effect.Effect<SecretId> = mint("sec_").pipe(
  Effect.map((id) => SecretId.make(id)),
);

export const mintDeliveryId: Effect.Effect<DeliveryId> = mint("dlv_").pipe(
  Effect.map((id) => DeliveryId.make(id)),
);
