/** `auto automations list|get|apply|delete|secrets`. */
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import { type Automation, bindingEnv, type SecretBinding } from "../../domain/Automation.ts";
import { applySpec, decodeSpec } from "../automationSpec.ts";
import { withAutoClient } from "../connection.ts";
import { readSource } from "../input.ts";
import { automationArgument, findAutomation } from "../lookup.ts";
import { emit, fields, orDash, table } from "../output.ts";

const bindingsText = (bindings: ReadonlyArray<SecretBinding>): string =>
  bindings.length === 0
    ? "-"
    : bindings
        .map((binding) =>
          binding.env === undefined
            ? binding.secret
            : `${binding.secret} as ${bindingEnv(binding)}`,
        )
        .join(", ");

const automationText = (automation: Automation): string =>
  fields([
    ["id", automation.id],
    ["name", automation.name],
    ["repo", automation.repo],
    ["ref", orDash(automation.ref)],
    ["autoDir", automation.autoDir],
    ["trigger", automation.trigger.kind],
    ["env", automation.env.map((variable) => variable.key).join(", ") || "-"],
    ["secrets", bindingsText(automation.secrets)],
    ["concurrency", String(automation.concurrency)],
    ["maxAttempts", String(automation.maxAttempts)],
    ["dedupe", automation.dedupe],
    ["enabled", String(automation.enabled)],
    ["updatedAt", automation.updatedAt],
  ]);

const list = Command.make(
  "list",
  {},
  Effect.fn("cli.automations.list")(function* () {
    const client = yield* AutoClient;
    yield* emit(yield* client.listAutomations(), (automations) =>
      table(
        ["ID", "NAME", "TRIGGER", "ENABLED", "REPO"],
        automations.map((automation) => [
          automation.id,
          automation.name,
          automation.trigger.kind,
          String(automation.enabled),
          automation.repo,
        ]),
      ),
    );
  }),
).pipe(Command.withDescription("List automations"), withAutoClient);

const get = Command.make(
  "get",
  { automation: automationArgument },
  Effect.fn("cli.automations.get")(function* ({ automation }) {
    yield* emit(yield* findAutomation(automation), automationText);
  }),
).pipe(Command.withDescription("Show one automation"), withAutoClient);

const apply = Command.make(
  "apply",
  {
    file: Flag.String("file").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("The automation spec (JSON), or - for stdin"),
    ),
  },
  Effect.fn("cli.automations.apply")(function* ({ file }) {
    const spec = yield* readSource(file).pipe(Effect.flatMap((text) => decodeSpec(text, file)));
    yield* emit(
      yield* applySpec(spec),
      (result) => `${result.action} ${result.automation.id} ${result.automation.name}`,
    );
  }),
).pipe(
  Command.withDescription(
    "Create the automation named in a spec, or update the one with that name to match it " +
      "(read, then write: not atomic against a concurrent change)",
  ),
  Command.withExamples([
    {
      command: "auto automations apply -f .auto/automation.json",
      description: "Rerunnable: a second apply of the same spec reports unchanged",
    },
  ]),
  withAutoClient,
);

const remove = Command.make(
  "delete",
  { automation: automationArgument },
  Effect.fn("cli.automations.delete")(function* ({ automation }) {
    const client = yield* AutoClient;
    const found = yield* findAutomation(automation);
    yield* client.deleteAutomation(found.id);
    yield* emit(
      { deleted: found.id, name: found.name },
      (deleted) => `deleted ${deleted.deleted} ${deleted.name}`,
    );
  }),
).pipe(
  Command.withDescription("Delete an automation; its queued runs are cancelled"),
  withAutoClient,
);

const secrets = Command.make(
  "secrets",
  {
    automation: automationArgument,
    add: Flag.String("add").pipe(
      Flag.withDescription("Bind this secret (env name = secret name; repeatable)"),
      Flag.atLeast(0),
    ),
    remove: Flag.String("remove").pipe(
      Flag.withDescription("Unbind this secret (repeatable)"),
      Flag.atLeast(0),
    ),
  },
  Effect.fn("cli.automations.secrets")(function* (input) {
    const client = yield* AutoClient;
    const current = yield* findAutomation(input.automation);
    const kept = current.secrets.filter((binding) => !input.remove.includes(binding.secret));
    const added = [...new Set(input.add)]
      .filter((name) => !kept.some((binding) => binding.secret === name))
      .map((secret): SecretBinding => ({ secret }));
    const bindings = [...kept, ...added];
    const changed = added.length > 0 || kept.length !== current.secrets.length;
    const automation = changed
      ? yield* client.updateAutomation(current.id, { secrets: bindings })
      : current;
    yield* emit({ automation: automation.id, secrets: automation.secrets }, (result) =>
      bindingsText(result.secrets),
    );
  }),
).pipe(
  Command.withDescription(
    "Show or change which secrets an automation receives (read, then write: not atomic)",
  ),
  Command.withExamples([
    {
      command: "auto automations secrets sentry-fix --add GH_TOKEN --remove OLD_TOKEN",
      description: "Bind GH_TOKEN and unbind OLD_TOKEN",
    },
  ]),
  withAutoClient,
);

export const automations = Command.make("automations").pipe(
  Command.withDescription("Manage automations"),
  Command.withSubcommands([list, get, apply, remove, secrets]),
);
