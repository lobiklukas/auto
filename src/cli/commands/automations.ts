/** `auto automations list|get|apply|run|delete|secrets`. */
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import { type Automation, bindingEnv, type SecretBinding } from "../../domain/Automation.ts";
import { DEFAULT_SCHEDULE_TIMEZONE } from "../../domain/Schedule.ts";
import type { Trigger } from "../../domain/Trigger.ts";
import { applySpec, decodeSpec } from "../automationSpec.ts";
import { withAutoClient } from "../connection.ts";
import { parseJson, readSource } from "../input.ts";
import { automationArgument, findAutomation } from "../lookup.ts";
import { emit, fields, hookResponseText, orDash, table } from "../output.ts";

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

const triggerText = (trigger: Trigger): string =>
  trigger.kind === "schedule"
    ? `schedule (${trigger.cron}, ${trigger.timezone ?? DEFAULT_SCHEDULE_TIMEZONE})`
    : trigger.kind;

const automationText = (automation: Automation): string =>
  fields([
    ["id", automation.id],
    ["name", automation.name],
    ["repo", automation.repo],
    ["ref", orDash(automation.ref)],
    ["autoDir", automation.autoDir],
    ["trigger", triggerText(automation.trigger)],
    [
      "notify",
      automation.notify === null
        ? "off"
        : `${automation.notify.secret} on ${automation.notify.on.join(", ")}`,
    ],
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

const run = Command.make(
  "run",
  {
    automation: automationArgument,
    event: Flag.String("event").pipe(
      Flag.withDescription("The run's event: a JSON file, or - for stdin"),
    ),
    dedupeKey: Flag.String("dedupe-key").pipe(
      Flag.withDescription(
        "Deduplicate by this key under the automation's dedupe policy (default: never)",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("cli.automations.run")(function* (input) {
    const event = yield* readSource(input.event).pipe(
      Effect.flatMap((text) => parseJson(text, input.event)),
    );
    const client = yield* AutoClient;
    const automation = yield* findAutomation(input.automation);
    const response = yield* client.runAutomation(automation.id, {
      event,
      ...Option.match(input.dedupeKey, {
        onNone: () => ({}),
        onSome: (dedupeKey) => ({ dedupeKey }),
      }),
    });
    yield* emit(response, hookResponseText);
  }),
).pipe(
  Command.withDescription(
    "Run an automation now with an event, past its trigger's verification and filters " +
      "(recorded as a manual delivery)",
  ),
  Command.withExamples([
    {
      command: "auto automations run sentry-fix --event issue.json --dedupe-key sentry:7904415565",
      description: "Rerun a Sentry fix for one issue, unless a run for it is already going",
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
  Command.withSubcommands([list, get, apply, run, remove, secrets]),
);
