/**
 * Where the CLI finds its server: profiles in `~/.config/auto/config.json`
 * (`$XDG_CONFIG_HOME/auto/config.json` when set), written by `auto login`.
 * `AUTO_URL` replaces the selected profile, `AUTO_TOKEN` its token.
 */
import { Config, Effect, FileSystem, Option, Path, type Redacted, Schema } from "effect";
import { Flag, GlobalFlag } from "effect/cli";
import { InvalidInput, NotLoggedIn } from "./failures.ts";
import { envVariable, secretEnvVariable } from "./input.ts";

const DEFAULT_PROFILE = "default";

export const ProfileFlag = GlobalFlag.Setting("profile")({
  flag: Flag.String("profile").pipe(
    Flag.withDescription("The profile to use (default: $AUTO_PROFILE, else 'default')"),
    Flag.optional,
  ),
});

const Profile = Schema.Struct({
  url: Schema.String,
  token: Schema.optional(Schema.RedactedFromValue(Schema.String)),
});
type Profile = typeof Profile.Type;

const ConfigFile = Schema.Struct({ profiles: Schema.Record(Schema.String, Profile) });
type ConfigFile = typeof ConfigFile.Type;
const ConfigFileJson = Schema.fromJsonString(ConfigFile);

const environment = Config.all({
  url: envVariable("AUTO_URL"),
  token: secretEnvVariable("AUTO_TOKEN"),
  profile: envVariable("AUTO_PROFILE"),
  configHome: envVariable("XDG_CONFIG_HOME"),
  home: envVariable("HOME"),
});

type Environment = Config.Success<typeof environment>;

/** `AUTO_TOKEN`, when it is set and not blank. */
export const environmentToken = environment.pipe(Effect.map((env) => env.token));

/** `--profile`, else `$AUTO_PROFILE`, else `default`. */
const profileName = Effect.fn("cli.profileName")(function* (env: Environment) {
  const flag = yield* ProfileFlag;
  return Option.getOrElse(
    Option.orElse(flag, () => env.profile),
    () => DEFAULT_PROFILE,
  );
});

export const selectedProfile = environment.pipe(Effect.flatMap(profileName));

const configFilePath = Effect.fn("cli.configFilePath")(function* (env: Environment) {
  const path = yield* Path.Path;
  const configHome = Option.orElse(env.configHome, () =>
    Option.map(env.home, (home) => path.join(home, ".config")),
  );
  if (Option.isNone(configHome)) {
    return yield* new InvalidInput({ message: "neither XDG_CONFIG_HOME nor HOME is set" });
  }
  return path.join(configHome.value, "auto", "config.json");
});

const noProfiles: ConfigFile = { profiles: {} };

/** The config file's profiles; none when the file does not exist yet. */
const readConfigFile = Effect.fn("cli.readConfigFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone,
    ),
  );
  if (Option.isNone(text)) return noProfiles;
  return yield* Schema.decodeUnknownEffect(ConfigFileJson)(text.value).pipe(
    Effect.mapError(
      (issue) => new InvalidInput({ message: `invalid config file ${file}: ${issue.message}` }),
    ),
  );
});

/**
 * Writes one profile, keeping the others. The file is replaced whole by a
 * rename, so it is never half written, and is readable by its owner only.
 */
export const saveProfile = Effect.fn("cli.saveProfile")(function* (name: string, profile: Profile) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* configFilePath(yield* environment);
  const current = yield* readConfigFile(file);
  const next: ConfigFile = { profiles: { ...current.profiles, [name]: profile } };
  const encoded = yield* Schema.encodeEffect(ConfigFile)(next);
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  // A fresh file (`wx`) takes `mode`; a leftover one could be readable by others.
  const staged = `${file}.tmp`;
  yield* fs.remove(staged, { force: true });
  yield* fs.writeFileString(staged, `${JSON.stringify(encoded, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  yield* fs.rename(staged, file);
  return file;
});

type Connection = {
  readonly profile: string;
  readonly url: string;
  readonly token: Redacted.Redacted<string> | undefined;
};

/**
 * `AUTO_URL` replaces the profile entirely, so a profile's token is never sent
 * to another server; `AUTO_TOKEN` overrides the token either way.
 */
export const resolveConnection = Effect.gen(function* () {
  const env = yield* environment;
  const name = yield* profileName(env);
  const token = Option.getOrUndefined(env.token);
  if (Option.isSome(env.url)) {
    return { profile: name, url: env.url.value, token } satisfies Connection;
  }
  const saved = (yield* readConfigFile(yield* configFilePath(env))).profiles[name];
  if (saved === undefined) {
    return yield* new NotLoggedIn({
      message: `no server for profile "${name}": run \`auto login --url <server> --token -\` or set AUTO_URL`,
    });
  }
  return { profile: name, url: saved.url, token: token ?? saved.token } satisfies Connection;
});
