/**
 * `auto trigger`: fires an automation's hook with an event file, sent byte for
 * byte. `--secret-env` names the env variable holding the trigger's secret,
 * and the automation's trigger decides what it is: an `http` trigger's token,
 * sent as `X-Auto-Token`, or a `sentry` trigger's client secret, which signs
 * the body sent with the headers Sentry sends (until the server's Sentry
 * trigger lands, the contract answers every Sentry hook 401).
 */
import { Clock, Effect, Option, Redacted } from "effect";
import { Command, Flag } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import {
  SENTRY_RESOURCE_HEADER,
  SENTRY_SIGNATURE_HEADER,
  SENTRY_TIMESTAMP_HEADER,
  signSentryBody,
} from "../../core/triggers/sentrySignature.ts";
import type { Automation } from "../../domain/Automation.ts";
import type { HookResponse } from "../../domain/Delivery.ts";
import { TOKEN_HEADER } from "../../domain/Trigger.ts";
import { InvalidInput } from "../failures.ts";
import { readSource, secretFromEnv } from "../input.ts";
import { withAutoClient } from "../connection.ts";
import { automationArgument, findAutomation } from "../lookup.ts";
import { emit, fields, orDash } from "../output.ts";

/** The headers Sentry sends with an issue webhook, signed with `clientSecret`. */
export const sentryHeaders = Effect.fn("cli.sentryHeaders")(function* (
  clientSecret: Redacted.Redacted<string>,
  body: string,
) {
  const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  return {
    [SENTRY_RESOURCE_HEADER]: "issue",
    [SENTRY_TIMESTAMP_HEADER]: String(seconds),
    [SENTRY_SIGNATURE_HEADER]: yield* signSentryBody(Redacted.value(clientSecret), body),
    "request-id": yield* Effect.sync(() => globalThis.crypto.randomUUID()),
  };
});

/** The headers that carry `secret` the way `automation`'s trigger verifies a hook. */
export const hookHeaders = Effect.fn("cli.hookHeaders")(function* (
  automation: Automation,
  secret: Redacted.Redacted<string>,
  body: string,
) {
  const { trigger } = automation;
  switch (trigger.kind) {
    case "http": {
      if (trigger.tokenSecret === undefined) {
        return yield* new InvalidInput({
          message: `${automation.name}'s http trigger has no tokenSecret; drop --secret-env`,
        });
      }
      const headers: Readonly<Record<string, string>> = { [TOKEN_HEADER]: Redacted.value(secret) };
      return headers;
    }
    case "sentry":
      return yield* sentryHeaders(secret, body);
  }
});

const hookText = (response: HookResponse): string =>
  fields([
    ["delivery", response.delivery.id],
    ["status", response.delivery.status],
    ["reason", orDash(response.delivery.reason)],
    ["run", response.run === null ? "-" : `${response.run.id} (${response.run.status})`],
  ]);

export const trigger = Command.make(
  "trigger",
  {
    automation: automationArgument,
    event: Flag.String("event").pipe(
      Flag.withDescription("The request body: a JSON file, or - for stdin"),
    ),
    secretEnv: Flag.String("secret-env").pipe(
      Flag.withDescription(
        "The env variable holding the trigger's secret: an http trigger's token, " +
          "or the Sentry client secret the body is signed with",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("cli.trigger")(function* (input) {
    const body = yield* readSource(input.event);
    const secret = yield* Effect.transposeOption(
      Option.map(input.secretEnv, (name) => secretFromEnv(name, "--secret-env")),
    );
    const client = yield* AutoClient;
    const automation = yield* findAutomation(input.automation);
    const headers = Option.isSome(secret) ? yield* hookHeaders(automation, secret.value, body) : {};
    yield* emit(yield* client.trigger(automation.id, { body, headers }), hookText);
  }),
).pipe(
  Command.withDescription(
    "Fire an automation's hook (POST /hooks/:id): prints the delivery and the run it queued",
  ),
  Command.withExamples([
    { command: "auto trigger hello --event .auto/event.json", description: "An http trigger" },
    {
      command: "auto trigger hello --event .auto/event.json --secret-env HELLO_TOKEN",
      description: "An http trigger with a tokenSecret, the token from $HELLO_TOKEN",
    },
    {
      command: "auto trigger sentry-fix --event issue.json --secret-env SENTRY_CLIENT_SECRET",
      description: "A Sentry issue webhook, signed with $SENTRY_CLIENT_SECRET",
    },
  ]),
  withAutoClient,
);
