/**
 * The automation form's state and how it maps to and from an automation. The
 * text fields are a `Validation` (the domain Schemas are its rules); the rows
 * (env, secret bindings, filter tags) and the toggles are plain state, checked
 * on submit by `automationInputOf`. What only the server can check (bindings
 * against existing secrets, env name clashes) comes back as its error.
 */
import { Option, Schema } from "effect";
import { Validation } from "effect/ui";
import {
  AutoDir,
  type Automation,
  type AutomationInput,
  AutomationName,
  Concurrency,
  DEFAULT_AUTO_DIR,
  DEFAULT_CONCURRENCY,
  DEFAULT_DEDUPE,
  DEFAULT_MAX_ATTEMPTS,
  DedupePolicy,
  EnvName,
  MAX_ATTEMPTS_LIMIT,
  MAX_AUTOMATION_NAME_CHARS,
  MAX_CONCURRENCY,
  MaxAttempts,
  RepoLocation,
  type SecretBinding,
} from "../../../domain/Automation.ts";
import {
  type SentryFilters,
  SentryIssueEvent,
  SentryLevel,
  type Trigger,
} from "../../../domain/Trigger.ts";

const Rule = Validation.Rule;

// Numbers come from text inputs; the rules are the Schemas the API decodes with.
const ConcurrencyText = Schema.NumberFromString.pipe(Schema.decodeTo(Concurrency));
const MaxAttemptsText = Schema.NumberFromString.pipe(Schema.decodeTo(MaxAttempts));
const MinEventsText = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))),
);

export const TriggerKindChoice = Schema.Literals(["http", "sentry"]);

const isSentry = (values: { readonly trigger: string }) => values.trigger === "sentry";

const isHttpUrl = (text: string): boolean => {
  try {
    return ["http:", "https:"].includes(new URL(text).protocol);
  } catch {
    return false;
  }
};

export const AutomationValidation = Validation.make({
  name: {
    required: "Name is required",
    rules: [
      Rule.fromSchema(AutomationName, (name) =>
        name.trim() === ""
          ? "Name is required"
          : `Name must be ${MAX_AUTOMATION_NAME_CHARS} characters or fewer`,
      ),
    ],
  },
  repo: {
    required: "Repository is required",
    rules: [Rule.fromSchema(RepoLocation, "Repository is required")],
  },
  ref: { rules: [] },
  autoDir: {
    rules: [Rule.fromSchema(AutoDir, "Use a relative folder inside the repository")],
  },
  concurrency: {
    rules: [Rule.fromSchema(ConcurrencyText, `Use a whole number from 1 to ${MAX_CONCURRENCY}`)],
  },
  maxAttempts: {
    rules: [Rule.fromSchema(MaxAttemptsText, `Use a whole number from 1 to ${MAX_ATTEMPTS_LIMIT}`)],
  },
  dedupe: { rules: [Rule.oneOf(DedupePolicy.literals)] },
  trigger: { rules: [Rule.oneOf(TriggerKindChoice.literals)] },
  tokenSecret: { rules: [] },
  clientSecret: { required: (values) => isSentry(values) && "Choose the client secret" },
  authToken: { required: (values) => isSentry(values) && "Choose the API token" },
  baseUrl: {
    rules: [
      [
        (value, values) => !isSentry(values) || isHttpUrl(value.trim()),
        "Use an http(s) URL, e.g. https://sentry.io",
      ],
    ],
  },
  projects: { rules: [] },
  environments: { rules: [] },
  minEvents: {
    rules: [
      [
        (value, values) =>
          !isSentry(values) || Option.isSome(Schema.decodeOption(MinEventsText)(value.trim())),
        "Use a whole number of 1 or more",
      ],
    ],
  },
});

export type AutomationFormState = typeof AutomationValidation.State.Type;
export type AutomationFormValues = AutomationFormState["values"];
export const FormField = Schema.Literals([
  "name",
  "repo",
  "ref",
  "autoDir",
  "concurrency",
  "maxAttempts",
  "dedupe",
  "trigger",
  "tokenSecret",
  "clientSecret",
  "authToken",
  "baseUrl",
  "projects",
  "environments",
  "minEvents",
]);
export type FormField = typeof FormField.Type;

export const EnvRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  value: Schema.String,
});
export type EnvRow = typeof EnvRow.Type;

/** A selected secret; a blank `env` means the secret's name. */
export const BindingRow = Schema.Struct({ secret: Schema.String, env: Schema.String });
export type BindingRow = typeof BindingRow.Type;

/** A tag filter: the key, and its accepted values comma-separated. */
export const TagRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  values: Schema.String,
});
export type TagRow = typeof TagRow.Type;

/** Everything the form holds besides the `Validation` state. */
export const FormRows = Schema.Struct({
  enabled: Schema.Boolean,
  envRows: Schema.Array(EnvRow),
  bindings: Schema.Array(BindingRow),
  on: Schema.Array(SentryIssueEvent),
  levels: Schema.Array(SentryLevel),
  unhandledOnly: Schema.Boolean,
  tagRows: Schema.Array(TagRow),
  /** The next row id, so rows keep their keys while others are removed. */
  nextRowId: Schema.Int,
});
export type FormRows = typeof FormRows.Type;

const emptyValues: AutomationFormValues = {
  name: "",
  repo: "",
  ref: "",
  autoDir: DEFAULT_AUTO_DIR,
  concurrency: String(DEFAULT_CONCURRENCY),
  maxAttempts: String(DEFAULT_MAX_ATTEMPTS),
  dedupe: DEFAULT_DEDUPE,
  trigger: "http",
  tokenSecret: "",
  clientSecret: "",
  authToken: "",
  baseUrl: "",
  projects: "",
  environments: "",
  minEvents: "",
};

export const emptyForm = (): AutomationFormState => AutomationValidation.init(emptyValues);

export const emptyRows = (): FormRows => ({
  enabled: true,
  envRows: [],
  bindings: [],
  on: ["created"],
  levels: [],
  unhandledOnly: false,
  tagRows: [],
  nextRowId: 0,
});

const joined = (values: ReadonlyArray<string> | undefined): string => (values ?? []).join(", ");

/** The form filled in with an automation, to edit it. */
export const formOf = (
  automation: Automation,
): { readonly form: AutomationFormState; readonly rows: FormRows } => {
  const { trigger } = automation;
  const filters = trigger.kind === "sentry" ? trigger.filters : undefined;
  const tagEntries = Object.entries(filters?.tags ?? {});
  return {
    form: AutomationValidation.init({
      ...emptyValues,
      name: automation.name,
      repo: automation.repo,
      ref: automation.ref ?? "",
      autoDir: automation.autoDir,
      concurrency: String(automation.concurrency),
      maxAttempts: String(automation.maxAttempts),
      dedupe: automation.dedupe,
      trigger: trigger.kind,
      tokenSecret: trigger.kind === "http" ? (trigger.tokenSecret ?? "") : "",
      clientSecret: trigger.kind === "sentry" ? trigger.clientSecret : "",
      authToken: trigger.kind === "sentry" ? trigger.authToken : "",
      baseUrl: trigger.kind === "sentry" ? (trigger.baseUrl ?? "") : "",
      projects: joined(filters?.projects),
      environments: joined(filters?.environments),
      minEvents: filters?.minEvents === undefined ? "" : String(filters.minEvents),
    }),
    rows: {
      enabled: automation.enabled,
      envRows: automation.env.map((variable, index) => ({ id: `env-${index}`, ...variable })),
      bindings: automation.secrets.map((binding) => ({
        secret: binding.secret,
        env: binding.env ?? "",
      })),
      on: filters?.on ?? ["created"],
      levels: filters?.levels ?? [],
      unhandledOnly: filters?.unhandledOnly ?? false,
      tagRows: tagEntries.map(([key, values], index) => ({
        id: `tag-${index}`,
        key,
        values: joined(values),
      })),
      nextRowId: automation.env.length + tagEntries.length,
    },
  };
};

/** Comma- or newline-separated entries, trimmed, blanks dropped. */
export const splitList = (text: string): ReadonlyArray<string> =>
  text
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

const isEnvName = (name: string): boolean => Option.isSome(Schema.decodeOption(EnvName)(name));

const ENV_NAME_RULE = "letters, digits and underscores, not starting with a digit";

type Checked<A> = { readonly value: A } | { readonly error: string };

const checkEnv = (rows: ReadonlyArray<EnvRow>): Checked<AutomationInput["env"]> => {
  const env = rows
    .map((row) => ({ key: row.key.trim(), value: row.value.trim() }))
    .filter((row) => row.key !== "" || row.value !== "");
  if (env.some((row) => row.key === "")) {
    return { error: "Every environment variable needs a key." };
  }
  if (env.some((row) => !isEnvName(row.key))) {
    return { error: `Environment variable keys are ${ENV_NAME_RULE}.` };
  }
  if (new Set(env.map((row) => row.key)).size !== env.length) {
    return { error: "Environment variable keys must be unique." };
  }
  return { value: env };
};

const checkBindings = (rows: ReadonlyArray<BindingRow>): Checked<ReadonlyArray<SecretBinding>> => {
  const invalid = rows.find((row) => row.env.trim() !== "" && !isEnvName(row.env.trim()));
  if (invalid !== undefined) {
    return { error: `The env name for ${invalid.secret} must be ${ENV_NAME_RULE}.` };
  }
  return {
    value: rows.map((row) =>
      row.env.trim() === "" ? { secret: row.secret } : { secret: row.secret, env: row.env.trim() },
    ),
  };
};

const checkTags = (rows: ReadonlyArray<TagRow>): Checked<SentryFilters["tags"]> => {
  const tags = rows
    .map((row) => ({ key: row.key.trim(), values: splitList(row.values) }))
    .filter((row) => row.key !== "" || row.values.length > 0);
  const keyless = tags.find((row) => row.key === "");
  if (keyless !== undefined) return { error: "Every tag filter needs a tag name." };
  const valueless = tags.find((row) => row.values.length === 0);
  if (valueless !== undefined) {
    return { error: `The tag filter ${valueless.key} needs at least one value.` };
  }
  if (new Set(tags.map((row) => row.key)).size !== tags.length) {
    return { error: "Each tag can be filtered once." };
  }
  return {
    value:
      tags.length === 0 ? undefined : Object.fromEntries(tags.map((row) => [row.key, row.values])),
  };
};

const sentryTrigger = (
  values: AutomationFormValues,
  rows: FormRows,
  tags: SentryFilters["tags"],
): Trigger => {
  const baseUrl = values.baseUrl.trim();
  const minEvents = Schema.decodeOption(MinEventsText)(values.minEvents.trim());
  const projects = splitList(values.projects);
  const environments = splitList(values.environments);
  // A list left empty is no filter (an empty list in the trigger would match nothing).
  const filters: SentryFilters = {
    on: rows.on,
    ...(projects.length === 0 ? {} : { projects }),
    ...(environments.length === 0 ? {} : { environments }),
    ...(tags === undefined ? {} : { tags }),
    ...(rows.levels.length === 0 ? {} : { levels: rows.levels }),
    ...(rows.unhandledOnly ? { unhandledOnly: true } : {}),
    ...(Option.isSome(minEvents) ? { minEvents: minEvents.value } : {}),
  };
  return {
    kind: "sentry",
    clientSecret: values.clientSecret,
    authToken: values.authToken,
    ...(baseUrl === "" ? {} : { baseUrl }),
    filters,
  };
};

/**
 * The whole automation the validated form describes (create and edit send
 * every field), or the first problem in its rows. `values` passed the
 * `Validation`.
 */
export const automationInputOf = (
  values: AutomationFormValues,
  rows: FormRows,
): Checked<AutomationInput> => {
  const env = checkEnv(rows.envRows);
  if ("error" in env) return env;
  const secrets = checkBindings(rows.bindings);
  if ("error" in secrets) return secrets;
  const tags = values.trigger === "sentry" ? checkTags(rows.tagRows) : { value: undefined };
  if ("error" in tags) return tags;
  const ref = values.ref.trim();
  const concurrency = Schema.decodeOption(ConcurrencyText)(values.concurrency.trim());
  const maxAttempts = Schema.decodeOption(MaxAttemptsText)(values.maxAttempts.trim());
  const dedupe = Schema.decodeUnknownOption(DedupePolicy)(values.dedupe);
  const tokenSecret = values.tokenSecret;
  return {
    value: {
      name: values.name.trim(),
      repo: values.repo.trim(),
      ref: ref === "" ? null : ref,
      autoDir: values.autoDir.trim() === "" ? DEFAULT_AUTO_DIR : values.autoDir.trim(),
      env: env.value,
      secrets: secrets.value,
      trigger:
        values.trigger === "sentry"
          ? sentryTrigger(values, rows, tags.value)
          : { kind: "http", ...(tokenSecret === "" ? {} : { tokenSecret }) },
      ...(Option.isSome(concurrency) ? { concurrency: concurrency.value } : {}),
      ...(Option.isSome(maxAttempts) ? { maxAttempts: maxAttempts.value } : {}),
      ...(Option.isSome(dedupe) ? { dedupe: dedupe.value } : {}),
      enabled: rows.enabled,
    },
  };
};
