import { Clock, Effect } from "effect";
import {
  AutomationId,
  DeliveryId,
  InvitationId,
  NotificationId,
  RunId,
  SecretId,
} from "../domain/Ids.ts";

/**
 * The repository's id shape: Crockford base32 (no `i`, `l`, `o`, `u`) with ten
 * characters of millisecond timestamp and sixteen of randomness. Sortable,
 * unique, and safe as a URL segment or a directory name.
 */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;

const encodeTime = (millis: number): string => {
  let remaining = millis;
  const out: string[] = [];
  for (let index = 0; index < TIME_CHARS; index += 1) {
    out.unshift(ALPHABET.charAt(remaining % ALPHABET.length));
    remaining = Math.floor(remaining / ALPHABET.length);
  }
  return out.join("");
};

/**
 * 80 random bits from the CSPRNG (Effect's Random is not one), so an id cannot
 * be guessed: an http hook without a token is reached by its automation id
 * alone. A byte modulo 32 is uniform, since 256 is a multiple of 32.
 */
const randomChars = Effect.sync(() =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(RANDOM_CHARS)), (byte) =>
    ALPHABET.charAt(byte % ALPHABET.length),
  ).join(""),
);

const mint = (prefix: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const millis = yield* Clock.currentTimeMillis;
    return `${prefix}${encodeTime(millis)}${yield* randomChars}`;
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

export const mintNotificationId: Effect.Effect<NotificationId> = mint("ntf_").pipe(
  Effect.map((id) => NotificationId.make(id)),
);

export const mintInvitationId: Effect.Effect<InvitationId> = mint("inv_").pipe(
  Effect.map((id) => InvitationId.make(id)),
);
