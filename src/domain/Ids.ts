/**
 * The ids and scalars every contract names. Ids follow the repo's one shape:
 * a prefix and 26 characters of Crockford base32 (10 of millisecond timestamp,
 * 16 of randomness), safe as a directory name, a URL segment and an object name.
 */
import { Schema } from "effect";

/** Automation ids (`aut_`). */
export const AutomationId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^aut_[0-9abcdefghjkmnpqrstvwxyz]{26}$/)),
  Schema.brand("AutomationId"),
);
export type AutomationId = typeof AutomationId.Type;

/** Run ids (`run_`). */
export const RunId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^run_[0-9abcdefghjkmnpqrstvwxyz]{26}$/)),
  Schema.brand("RunId"),
);
export type RunId = typeof RunId.Type;

/** ISO 8601, UTC (the shape `Date.prototype.toISOString` produces). */
export const Timestamp = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)),
);
export type Timestamp = typeof Timestamp.Type;
