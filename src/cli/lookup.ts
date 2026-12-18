/** Finds automations by id or name and secrets by name, as the commands take them. */
import { Effect, Schema } from "effect";
import { Argument } from "effect/cli";
import { AutoClient } from "../client/AutoClient.ts";
import { AutomationId } from "../domain/Ids.ts";
import { InvalidInput, NotFound } from "./failures.ts";

const isAutomationId = Schema.is(AutomationId);

export const automationArgument = Argument.String("automation").pipe(
  Argument.withDescription("The automation's id or name"),
);

/** An automation by its id (`aut_…`) or its name. */
export const findAutomation = Effect.fn("cli.findAutomation")(function* (reference: string) {
  const client = yield* AutoClient;
  if (isAutomationId(reference)) return yield* client.getAutomation(reference);
  const matches = (yield* client.listAutomations()).filter(
    (automation) => automation.name === reference,
  );
  const [first, ...rest] = matches;
  if (first === undefined) return yield* new NotFound({ message: `no automation ${reference}` });
  if (rest.length > 0) {
    return yield* new InvalidInput({
      message: `${matches.length} automations are named ${reference}; use an id: ${matches
        .map((automation) => automation.id)
        .join(", ")}`,
    });
  }
  return first;
});

/** The secret named `name`, if it exists. */
export const findSecret = Effect.fn("cli.findSecret")(function* (name: string) {
  const client = yield* AutoClient;
  return (yield* client.listSecrets()).find((secret) => secret.name === name);
});
