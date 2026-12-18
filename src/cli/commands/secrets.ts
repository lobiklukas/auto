/** `auto secrets list|set|delete`. Values go in (stdin) and never come back out. */
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import { type Secret, SecretName } from "../../domain/Secret.ts";
import { withAutoClient } from "../connection.ts";
import { NotFound } from "../failures.ts";
import { readSecretValue } from "../input.ts";
import { findSecret } from "../lookup.ts";
import { emit, orDash, table } from "../output.ts";

const nameArgument = Argument.String("name").pipe(
  Argument.withDescription("The secret's name (also its default env name)"),
  Argument.withSchema(SecretName),
);

const secretRow = (secret: Secret) => [
  secret.name,
  secret.usedBy.join(", ") || "-",
  orDash(secret.lastUsedAt),
  secret.description,
];

const list = Command.make(
  "list",
  {},
  Effect.fn("cli.secrets.list")(function* () {
    const client = yield* AutoClient;
    yield* emit(yield* client.listSecrets(), (secrets) =>
      table(["NAME", "USED BY", "LAST USED", "DESCRIPTION"], secrets.map(secretRow)),
    );
  }),
).pipe(Command.withDescription("List secrets (names and usage, never values)"), withAutoClient);

const set = Command.make(
  "set",
  {
    name: nameArgument,
    description: Flag.String("description").pipe(
      Flag.withDescription("What the secret is for"),
      Flag.optional,
    ),
  },
  Effect.fn("cli.secrets.set")(function* ({ name, description }) {
    const client = yield* AutoClient;
    const value = yield* readSecretValue(name);
    const existing = yield* findSecret(name);
    const described = Option.match(description, {
      onNone: () => ({}),
      onSome: (text) => ({ description: text }),
    });
    const secret =
      existing === undefined
        ? yield* client.createSecret({ name, value, ...described })
        : yield* client.updateSecret(existing.id, { value, ...described });
    const action = existing === undefined ? "created" : "updated";
    yield* emit({ action, secret }, (result) => `${result.action} ${result.secret.name}`);
  }),
).pipe(
  Command.withDescription(
    "Create or rotate a secret; the value is read from stdin (a hidden prompt on a terminal). " +
      "Read, then write: a concurrent set of the same name may fail with a duplicate name",
  ),
  Command.withExamples([
    { command: "gh auth token | auto secrets set GH_TOKEN", description: "Store a GitHub token" },
  ]),
  withAutoClient,
);

const remove = Command.make(
  "delete",
  { name: nameArgument },
  Effect.fn("cli.secrets.delete")(function* ({ name }) {
    const client = yield* AutoClient;
    const existing = yield* findSecret(name);
    if (existing === undefined) return yield* new NotFound({ message: `no secret ${name}` });
    yield* client.deleteSecret(existing.id);
    yield* emit({ deleted: name }, (deleted) => `deleted ${deleted.deleted}`);
  }),
).pipe(
  Command.withDescription("Delete a secret (refused while an automation uses it)"),
  withAutoClient,
);

export const secrets = Command.make("secrets").pipe(
  Command.withDescription("Manage shared secrets"),
  Command.withSubcommands([list, set, remove]),
);
