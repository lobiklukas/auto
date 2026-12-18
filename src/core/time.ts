import { Clock, Effect } from "effect";

/** The current time as an ISO UTC `Timestamp`. */
export const nowIso: Effect.Effect<string> = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
);

/** `millis` from now as an ISO UTC `Timestamp`. */
export const isoAfter = (millis: number): Effect.Effect<string> =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => new Date(now + millis).toISOString()));
