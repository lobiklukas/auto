/** `auto login`: checks the server and the token, then saves them as a profile. */
import { Effect, Option, Redacted, Stdio } from "effect";
import { Command, Flag, Prompt } from "effect/cli";
import { makeAutoClient, normalizeBaseUrl } from "../../client/AutoClient.ts";
import { readSecretValue } from "../input.ts";
import { emit, fields } from "../output.ts";
import { environmentToken, saveProfile, selectedProfile } from "../profiles.ts";

/**
 * `--token -` reads it from stdin; without `--token`, `AUTO_TOKEN`, else a
 * hidden prompt when stdin is a terminal (empty for none), else none.
 */
const loginToken = Effect.fn("cli.loginToken")(function* (
  flag: Option.Option<Redacted.Redacted<string>>,
) {
  if (Option.isSome(flag)) {
    return Redacted.value(flag.value) === "-"
      ? Option.some(yield* readSecretValue("the admin token"))
      : flag;
  }
  const fromEnv = yield* environmentToken;
  if (Option.isSome(fromEnv)) return fromEnv;
  const stdio = yield* Stdio.Stdio;
  if (!(yield* stdio.stdinIsTerminal)) return Option.none();
  const answer = yield* Prompt.run(
    Prompt.Hidden({ message: "Admin token (empty for a server without auth)" }),
  );
  return Redacted.value(answer) === "" ? Option.none() : Option.some(answer);
});

export const login = Command.make(
  "login",
  {
    url: Flag.String("url").pipe(Flag.withDescription("The server's base URL")),
    token: Flag.Redacted("token").pipe(
      Flag.withDescription(
        "The admin token (AUTO_ADMIN_TOKEN); - reads it from stdin, which keeps it out of " +
          "shell history and ps. Default: $AUTO_TOKEN, else a hidden prompt on a terminal",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("cli.login")(function* (input) {
    const url = normalizeBaseUrl(input.url);
    const token = Option.getOrUndefined(yield* loginToken(input.token));
    const client = yield* makeAutoClient({ baseUrl: url, token });
    yield* client.listAutomations();
    const profile = yield* selectedProfile;
    const configFile = yield* saveProfile(profile, token === undefined ? { url } : { url, token });
    yield* emit({ profile, url, configFile }, (saved) =>
      fields([
        ["profile", saved.profile],
        ["url", saved.url],
        ["saved to", saved.configFile],
      ]),
    );
  }),
).pipe(
  Command.withDescription("Check a server and its admin token, and save them as a profile"),
  Command.withExamples([
    {
      command:
        'printf %s "$AUTO_ADMIN_TOKEN" | auto login --url https://auto.example.com --token -',
      description: "Save the default profile, the token read from stdin",
    },
  ]),
);
