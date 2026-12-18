import { DateTime, Effect } from "effect";

/** The current time as an ISO UTC `Timestamp`. */
export const nowIso: Effect.Effect<string> = DateTime.now.pipe(Effect.map(DateTime.formatIso));

/** `millis` from now as an ISO UTC `Timestamp`. */
export const isoAfter = (millis: number): Effect.Effect<string> =>
  DateTime.now.pipe(
    Effect.map((now) => DateTime.formatIso(DateTime.add(now, { milliseconds: millis }))),
  );
