/**
 * The `sentry` trigger. `verify` checks `Sentry-Hook-Signature` against the
 * integration's client secret before anything is stored, so the hook answers
 * at once (Sentry waits about a second). `evaluate` runs after the response:
 * it reads the issue and its latest event through `SentryApi` (an alert's
 * event comes inline), applies the trigger's filters, and queues one run per
 * issue (`sentry:<issueId>`) with the normalized `SentryEvent`.
 */
import { Effect, Redacted } from "effect";
import { HookRejected, TriggerFailed } from "../../domain/Delivery.ts";
import { DEFAULT_SENTRY_BASE_URL, type SentryTrigger } from "../../domain/Trigger.ts";
import { SentryApi } from "../sentryApi.ts";
import { Secrets } from "../secrets.ts";
import { Evaluation, type TriggerHandler } from "./handler.ts";
import { onFilterReason, sentryEvent, sentryFilterReason } from "./sentryFilters.ts";
import {
  SENTRY_RESOURCE_HEADER,
  SENTRY_SIGNATURE_HEADER,
  verifySentrySignature,
} from "./sentrySignature.ts";
import { classifySentryWebhook } from "./sentryWebhook.ts";

export const makeSentryTriggerHandler = Effect.gen(function* () {
  const secrets = yield* Secrets;
  const api = yield* SentryApi;

  const reveal = Effect.fn("SentryTrigger.reveal")(function* (name: string) {
    const values = yield* secrets
      .reveal([name])
      .pipe(Effect.mapError((error) => new TriggerFailed({ message: error.message })));
    const value = values.get(name);
    if (value === undefined) {
      return yield* new TriggerFailed({ message: `secret ${name} does not exist` });
    }
    return value;
  });

  const markUsed = Effect.fn("SentryTrigger.markUsed")((name: string) =>
    secrets
      .markUsed([name])
      .pipe(Effect.mapError((error) => new TriggerFailed({ message: error.message }))),
  );

  const verify: TriggerHandler<SentryTrigger>["verify"] = Effect.fn("SentryTrigger.verify")(
    function* ({ trigger, request }) {
      const signature = request.headers[SENTRY_SIGNATURE_HEADER];
      if (signature === undefined) {
        return yield* new HookRejected({ message: "Sentry-Hook-Signature required" });
      }
      const clientSecret = yield* reveal(trigger.clientSecret);
      const valid = yield* verifySentrySignature(
        Redacted.value(clientSecret),
        request.rawBody,
        signature,
      );
      if (!valid) return yield* new HookRejected({ message: "invalid Sentry-Hook-Signature" });
      yield* markUsed(trigger.clientSecret);
    },
  );

  const evaluate: TriggerHandler<SentryTrigger>["evaluate"] = Effect.fn("SentryTrigger.evaluate")(
    function* ({ trigger, delivery }) {
      const webhook = classifySentryWebhook(
        delivery.headers[SENTRY_RESOURCE_HEADER],
        delivery.body,
      );
      if (webhook._tag === "Skipped") return Evaluation.Ignore({ reason: webhook.reason });
      if (webhook._tag === "Issue") {
        const reason = onFilterReason(trigger.filters, webhook.on);
        if (reason !== null) return Evaluation.Ignore({ reason });
      }
      const request = {
        baseUrl: trigger.baseUrl ?? DEFAULT_SENTRY_BASE_URL,
        token: yield* reveal(trigger.authToken),
        issueId: webhook.issueId,
      };
      const [issue, event] = yield* Effect.all(
        [
          api.getIssue(request),
          webhook._tag === "EventAlert"
            ? Effect.succeed(webhook.event)
            : api.getLatestEvent(request),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError((error) => new TriggerFailed({ message: error.message })));
      yield* markUsed(trigger.authToken);
      const reason = sentryFilterReason(trigger.filters, issue, event);
      if (reason !== null) return Evaluation.Ignore({ reason });
      return Evaluation.Accept({
        event: sentryEvent(issue, event),
        dedupeKey: `sentry:${issue.id}`,
      });
    },
  );

  return { evaluation: "async", verify, evaluate } satisfies TriggerHandler<SentryTrigger>;
});
