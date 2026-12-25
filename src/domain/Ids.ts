/**
 * The ids and scalars every contract names. Ids follow the repo's one shape:
 * a prefix and 26 characters of Crockford base32 (10 of millisecond timestamp,
 * 16 of randomness), safe as a directory name, a URL segment and an object name.
 */
import { Schema } from "effect";

const ID_BODY = "[0-9abcdefghjkmnpqrstvwxyz]{26}";

/** Automation ids (`aut_`). */
export const AutomationId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^aut_${ID_BODY}$`))),
  Schema.brand("AutomationId"),
);
export type AutomationId = typeof AutomationId.Type;

/** Run ids (`run_`). */
export const RunId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^run_${ID_BODY}$`))),
  Schema.brand("RunId"),
);
export type RunId = typeof RunId.Type;

/** Secret ids (`sec_`). */
export const SecretId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^sec_${ID_BODY}$`))),
  Schema.brand("SecretId"),
);
export type SecretId = typeof SecretId.Type;

/** Delivery ids (`dlv_`). */
export const DeliveryId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^dlv_${ID_BODY}$`))),
  Schema.brand("DeliveryId"),
);
export type DeliveryId = typeof DeliveryId.Type;

/** Notification ids (`ntf_`). */
export const NotificationId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^ntf_${ID_BODY}$`))),
  Schema.brand("NotificationId"),
);
export type NotificationId = typeof NotificationId.Type;

/** Invitation ids (`inv_`). */
export const InvitationId = Schema.String.pipe(
  Schema.check(Schema.isPattern(new RegExp(`^inv_${ID_BODY}$`))),
  Schema.brand("InvitationId"),
);
export type InvitationId = typeof InvitationId.Type;

/** A user's id: opaque, minted by the sign-in library, so not of the shape above. */
export const UserId = Schema.String.pipe(
  Schema.check(Schema.isBetweenLength(1, 64)),
  Schema.brand("UserId"),
);
export type UserId = typeof UserId.Type;

/** ISO 8601, UTC (the shape `Date.prototype.toISOString` produces). */
export const Timestamp = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)),
);
export type Timestamp = typeof Timestamp.Type;
