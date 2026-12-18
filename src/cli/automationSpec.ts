/**
 * The automation spec `auto automations apply -f` reads: an `AutomationInput`
 * whose secret bindings may also be bare secret names. The spec is the whole
 * automation: a field it leaves out gets its default, so applying the same
 * spec twice changes nothing the second time.
 */
import { Effect, Schema, Struct } from "effect";
import { AutoClient } from "../client/AutoClient.ts";
import {
  type AutomationFields,
  fieldsFromInput,
  normalizeFields,
} from "../core/automationRules.ts";
import { Automation, AutomationInput, SecretBinding } from "../domain/Automation.ts";
import { SecretName } from "../domain/Secret.ts";
import { InvalidInput } from "./failures.ts";
import { sourceName } from "./input.ts";

const AutomationSpec = Schema.Struct({
  ...AutomationInput.fields,
  /** `"GH_TOKEN"` is short for `{ "secret": "GH_TOKEN" }`. */
  secrets: Schema.optional(Schema.Array(Schema.Union([SecretName, SecretBinding]))),
});
type AutomationSpec = typeof AutomationSpec.Type;

/** The spec in `text` (JSON), read from `source`. */
export const decodeSpec = (text: string, source: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AutomationSpec))(text).pipe(
    Effect.mapError(
      (issue) =>
        new InvalidInput({
          message: `invalid automation spec ${sourceName(source)}: ${issue.message}`,
        }),
    ),
  );

/** Every field the spec sets, with the server's defaults for the rest, as the server stores them. */
const specFields = (spec: AutomationSpec): AutomationFields =>
  normalizeFields(
    fieldsFromInput({
      ...spec,
      secrets: spec.secrets?.map((binding) =>
        typeof binding === "string" ? { secret: binding } : binding,
      ),
    }),
  );

const sameFields = Schema.toEquivalence(
  Automation.mapFields(Struct.omit(["id", "createdAt", "updatedAt"])),
);

type ApplyResult = {
  readonly action: "created" | "updated" | "unchanged";
  readonly automation: Automation;
};

/** Creates the automation named in the spec, or updates the one with that name to match it. */
export const applySpec = Effect.fn("cli.applySpec")(function* (spec: AutomationSpec) {
  const client = yield* AutoClient;
  const desired = specFields(spec);
  const named = (yield* client.listAutomations()).filter(
    (automation) => automation.name === desired.name,
  );
  const [current, ...others] = named;
  if (others.length > 0) {
    return yield* new InvalidInput({
      message: `${named.length} automations are named ${desired.name}; apply needs a unique name`,
    });
  }
  if (current === undefined) {
    return {
      action: "created",
      automation: yield* client.createAutomation(desired),
    } satisfies ApplyResult;
  }
  if (sameFields(desired, current)) {
    return { action: "unchanged", automation: current } satisfies ApplyResult;
  }
  return {
    action: "updated",
    automation: yield* client.updateAutomation(current.id, desired),
  } satisfies ApplyResult;
});
