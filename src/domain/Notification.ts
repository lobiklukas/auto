/**
 * Run notifications: an automation may name one secret holding a webhook URL
 * (e.g. a Slack incoming webhook) to POST a JSON message to when a run ends
 * `failed` or `interrupted`. An attempt is recorded whether it was sent or not.
 */
import { Effect, Schema } from "effect";
import type { Automation } from "./Automation.ts";
import { AutomationId, NotificationId, RunId, Timestamp } from "./Ids.ts";
import { RunStatus, type Run } from "./Run.ts";
import { SecretName } from "./Secret.ts";

/** The run outcomes that notify: a run that failed, or that ran out of attempts. */
export const NotifyOn = Schema.Literals(["failed", "interrupted"]);
export type NotifyOn = typeof NotifyOn.Type;

export const DEFAULT_NOTIFY_ON: ReadonlyArray<NotifyOn> = ["failed", "interrupted"];

/** Which secret holds the webhook URL, and which outcomes send to it (`on` non-empty, defaults to both). */
export const NotificationRule = Schema.Struct({
  secret: SecretName,
  on: Schema.Array(NotifyOn).pipe(
    Schema.check(Schema.isMinLength(1, { message: "notify on must list at least one outcome" })),
    Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<NotifyOn>>(DEFAULT_NOTIFY_ON)),
  ),
});
export type NotificationRule = typeof NotificationRule.Type;

export const NotificationStatus = Schema.Literals(["sent", "failed"]);
export type NotificationStatus = typeof NotificationStatus.Type;

/** One attempt to notify about a run; `reason` says why a `failed` attempt did not send. */
export const Notification = Schema.Struct({
  id: NotificationId,
  automationId: AutomationId,
  runId: RunId,
  secret: SecretName,
  status: NotificationStatus,
  reason: Schema.NullOr(Schema.String),
  attemptedAt: Timestamp,
});
export type Notification = typeof Notification.Type;

export const DEFAULT_NOTIFICATION_LIST_LIMIT = 50;
export const MAX_NOTIFICATION_LIST_LIMIT = 500;

/** How many notifications one list returns. */
export const NotificationListLimit = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_NOTIFICATION_LIST_LIMIT })),
);

/** The notification secret's value must be an http(s) URL; Slack's incoming webhook is one. */
const WEBHOOK_URL_PATTERN = /^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?(?:\?[^\s#]*)?$/;

export const WebhookUrl = Schema.Trim.pipe(
  Schema.check(Schema.isPattern(WEBHOOK_URL_PATTERN, { message: "webhook URL is not http(s)" })),
);

/** The JSON body POSTed to the webhook; Slack shows `text` and ignores the rest. */
export const NotificationPayload = Schema.Struct({
  text: Schema.String,
  automation: Schema.Struct({ id: AutomationId, name: Schema.String }),
  run: Schema.Struct({
    id: RunId,
    status: RunStatus,
    exitCode: Schema.NullOr(Schema.Int),
    error: Schema.NullOr(Schema.String),
    result: Schema.NullOr(Schema.Unknown),
    attempt: Schema.Int,
    finishedAt: Schema.NullOr(Timestamp),
  }),
});
export type NotificationPayload = typeof NotificationPayload.Type;

const RESULT_SUMMARY_CHARS = 160;

const clip = (text: string): string =>
  text.length <= RESULT_SUMMARY_CHARS ? text : `${text.slice(0, RESULT_SUMMARY_CHARS - 1)}…`;

const resultSummary = (result: unknown): string | undefined => {
  if (result === null || result === undefined) return undefined;
  const json = JSON.stringify(result);
  return json === undefined ? undefined : `result ${clip(json)}`;
};

/** One line for Slack's `text`: the automation, outcome and run, then the error or a short result. */
export const notificationText = (
  run: Pick<Run, "id" | "status" | "error" | "result">,
  automation: Pick<Automation, "name">,
): string => {
  const detail =
    run.error !== null && run.error.trim() !== "" ? run.error : resultSummary(run.result);
  return `auto: ${automation.name} ${run.status} — ${run.id}${detail === undefined ? "" : `: ${detail}`}`;
};

/** The webhook body for a run: a Slack-compatible `text` plus the structured fields (no event, no secrets). */
export const notificationPayload = (
  run: Run,
  automation: Pick<Automation, "id" | "name">,
): NotificationPayload => ({
  text: notificationText(run, automation),
  automation: { id: automation.id, name: automation.name },
  run: {
    id: run.id,
    status: run.status,
    exitCode: run.exitCode,
    error: run.error,
    result: run.result,
    attempt: run.attempt,
    finishedAt: run.finishedAt,
  },
});

export class NotificationStorageError extends Schema.TaggedError<NotificationStorageError>()(
  "NotificationStorageError",
  { message: Schema.String },
) {}
