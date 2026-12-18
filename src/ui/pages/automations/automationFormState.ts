/**
 * The automation form's state and how it maps to and from an automation. The
 * text fields are a `Validation` (the domain Schemas are its rules); the rows
 * (env, secret bindings, tag filters) and the toggles are plain state, whose
 * problems `rowErrors` finds per input. What only the server can check
 * (bindings against existing secrets, env name clashes) comes back as its
 * error. `formOf` then `automationInputOf` gives back the same automation.
 */
import { Option, Result, Schema } from "effect";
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
} from "../../../domain/Automation.ts";
import {
  MinEvents,
  SentryBaseUrl,
  type SentryFilters,
  SentryIssueEvent,
  SentryLevel,
  type Trigger,
  TriggerKind,
} from "../../../domain/Trigger.ts";

const Rule = Validation.Rule;

// Numbers come from text inputs; the rules are the Schemas the API decodes with.
const ConcurrencyText = Schema.NumberFromString.pipe(Schema.decodeTo(Concurrency));
const MaxAttemptsText = Schema.NumberFromString.pipe(Schema.decodeTo(MaxAttempts));
const MinEventsText = Schema.NumberFromString.pipe(Schema.decodeTo(MinEvents));

/** The form's text fields: `AutomationValidation` has an entry for each, and no other. */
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

type TriggerChoice = { readonly trigger: string };

const isSentry = (values: TriggerChoice): boolean => values.trigger === "sentry";

/** A rule of a Sentry field, which an http trigger leaves alone. */
const whenSentry = ([holds, message]: Validation.Rule<string>): Validation.Rule<
  string,
  TriggerChoice
> => [(value, values) => !isSentry(values) || holds(value, values), message];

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
  trigger: { rules: [Rule.oneOf(TriggerKind.literals)] },
  tokenSecret: { rules: [] },
  clientSecret: {
    required: (values: TriggerChoice) => isSentry(values) && "Choose the client secret",
  },
  authToken: { required: (values: TriggerChoice) => isSentry(values) && "Choose the API token" },
  baseUrl: {
    rules: [
      whenSentry(Rule.fromSchema(SentryBaseUrl, "Use an http(s) URL, e.g. https://sentry.io")),
    ],
  },
  projects: { rules: [] },
  environments: { rules: [] },
  minEvents: {
    rules: [whenSentry(Rule.fromSchema(MinEventsText, "Use a whole number of 1 or more"))],
  },
} satisfies Record<FormField, unknown>);

export type AutomationFormState = typeof AutomationValidation.State.Type;
export type AutomationFormValues = AutomationFormState["values"];

/** A row of an editable key-value list: an env variable, or a tag filter (values comma-separated). */
export const KeyValueRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  value: Schema.String,
});
export type KeyValueRow = typeof KeyValueRow.Type;

export const KeyValueList = Schema.Literals(["env", "tags"]);
export type KeyValueList = typeof KeyValueList.Type;

export const RowColumn = Schema.Literals(["key", "value"]);
export type RowColumn = typeof RowColumn.Type;

/** A selected secret; a blank `env` means the secret's name. */
export const BindingRow = Schema.Struct({ secret: Schema.String, env: Schema.String });
export type BindingRow = typeof BindingRow.Type;

/**
 * A Sentry list filter is either left out (every value matches) or set to
 * what is listed, so a set filter listing nothing matches nothing.
 */
export const SentryListFilter = Schema.Literals(["projects", "environments", "levels"]);
export type SentryListFilter = typeof SentryListFilter.Type;

/** Everything the form holds besides the text fields. */
export const FormRows = Schema.Struct({
  enabled: Schema.Boolean,
  env: Schema.Array(KeyValueRow),
  bindings: Schema.Array(BindingRow),
  on: Schema.Array(SentryIssueEvent),
  /** The list filters that are set; the others match everything. */
  setFilters: Schema.Array(SentryListFilter),
  levels: Schema.Array(SentryLevel),
  unhandledOnly: Schema.Boolean,
  tags: Schema.Array(KeyValueRow),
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
  env: [],
  bindings: [],
  on: ["created"],
  setFilters: [],
  levels: [],
  unhandledOnly: false,
  tags: [],
  nextRowId: 0,
});

const joined = (values: ReadonlyArray<string> | undefined): string => (values ?? []).join(", ");

const keyValueRows = (
  entries: ReadonlyArray<readonly [string, string]>,
  firstId: number,
): ReadonlyArray<KeyValueRow> =>
  entries.map(([key, value], index) => ({ id: `row-${firstId + index}`, key, value }));

/** The form filled in with an automation (or empty, to create one). */
export const formOf = (
  automation: Automation | null,
): { readonly form: AutomationFormState; readonly rows: FormRows } => {
  if (automation === null) return { form: emptyForm(), rows: emptyRows() };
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
      env: keyValueRows(
        automation.env.map((variable) => [variable.key, variable.value]),
        0,
      ),
      bindings: automation.secrets.map((binding) => ({
        secret: binding.secret,
        env: binding.env ?? "",
      })),
      on: filters?.on ?? ["created"],
      setFilters: SentryListFilter.literals.filter((filter) => filters?.[filter] !== undefined),
      levels: filters?.levels ?? [],
      unhandledOnly: filters?.unhandledOnly ?? false,
      tags: keyValueRows(
        tagEntries.map(([key, values]) => [key, joined(values)]),
        automation.env.length,
      ),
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

/** The id of a row's input, which its error describes. */
export const rowInputId = (rowId: string, column: RowColumn): string => `${rowId}-${column}`;

/** The id of a secret binding's env name input. */
export const bindingInputId = (secret: string): string => `secret-${secret}-env`;

/** Each row input's problem, by its id; empty when the rows make a valid automation. */
export type RowErrors = ReadonlyMap<string, string>;

const ENV_NAME_RULE = "Use letters, digits and underscores, not starting with a digit";

const isEnvName = (name: string): boolean => Option.isSome(Schema.decodeOption(EnvName)(name));

/** The rows with something typed in them; an empty row is left out. */
const filledRows = (rows: ReadonlyArray<KeyValueRow>): ReadonlyArray<KeyValueRow> =>
  rows.filter((row) => row.key.trim() !== "" || row.value.trim() !== "");

const keyProblems = (
  rows: ReadonlyArray<KeyValueRow>,
  messages: { readonly missing: string; readonly repeated: string },
  invalid: (key: string) => string | null,
): ReadonlyArray<readonly [string, string]> => {
  const seen = new Set<string>();
  return filledRows(rows).flatMap((row) => {
    const key = row.key.trim();
    const problem =
      key === "" ? messages.missing : (invalid(key) ?? (seen.has(key) ? messages.repeated : null));
    seen.add(key);
    return problem === null ? [] : [[rowInputId(row.id, "key"), problem] as const];
  });
};

export const rowErrors = (values: AutomationFormValues, rows: FormRows): RowErrors =>
  new Map([
    ...keyProblems(rows.env, { missing: "Name the variable", repeated: "Declared twice" }, (key) =>
      isEnvName(key) ? null : ENV_NAME_RULE,
    ),
    ...rows.bindings.flatMap((binding) =>
      binding.env.trim() === "" || isEnvName(binding.env.trim())
        ? []
        : [[bindingInputId(binding.secret), ENV_NAME_RULE] as const],
    ),
    ...(isSentry(values)
      ? keyProblems(rows.tags, { missing: "Name the tag", repeated: "Filtered twice" }, () => null)
      : []),
  ]);

/** A text field decoded with the Schema its `Validation` rule checked. */
const decodedText = <A>(schema: Schema.Codec<A, string>, text: string) =>
  Schema.decodeUnknownResult(schema)(text.trim()).pipe(Result.mapError((error) => error.message));

const sentryTrigger = (values: AutomationFormValues, rows: FormRows) =>
  Result.gen(function* () {
    const minEvents =
      values.minEvents.trim() === ""
        ? undefined
        : yield* decodedText(MinEventsText, values.minEvents);
    const isSet = (filter: SentryListFilter) => rows.setFilters.includes(filter);
    const tags = filledRows(rows.tags).map(
      (row) => [row.key.trim(), splitList(row.value)] as const,
    );
    const filters: SentryFilters = {
      on: rows.on,
      ...(isSet("projects") ? { projects: splitList(values.projects) } : {}),
      ...(isSet("environments") ? { environments: splitList(values.environments) } : {}),
      ...(tags.length === 0 ? {} : { tags: Object.fromEntries(tags) }),
      ...(isSet("levels") ? { levels: rows.levels } : {}),
      ...(rows.unhandledOnly ? { unhandledOnly: true } : {}),
      ...(minEvents === undefined ? {} : { minEvents }),
    };
    const baseUrl = values.baseUrl.trim();
    const trigger: Trigger = {
      kind: "sentry",
      clientSecret: values.clientSecret,
      authToken: values.authToken,
      ...(baseUrl === "" ? {} : { baseUrl }),
      filters,
    };
    return trigger;
  });

/**
 * The whole automation the form describes (create and edit send every
 * field), or the first problem in it. The view shows each problem on its
 * input; `values` passed the `Validation`.
 */
export const automationInputOf = (
  values: AutomationFormValues,
  rows: FormRows,
): Result.Result<AutomationInput, string> =>
  Result.gen(function* () {
    const [problem] = rowErrors(values, rows).values();
    if (problem !== undefined) return yield* Result.fail(problem);
    const ref = values.ref.trim();
    const autoDir = values.autoDir.trim();
    const tokenSecret = values.tokenSecret;
    const trigger: Trigger = isSentry(values)
      ? yield* sentryTrigger(values, rows)
      : { kind: "http", ...(tokenSecret === "" ? {} : { tokenSecret }) };
    return {
      name: values.name.trim(),
      repo: values.repo.trim(),
      ref: ref === "" ? null : ref,
      autoDir: autoDir === "" ? DEFAULT_AUTO_DIR : autoDir,
      env: filledRows(rows.env).map((row) => ({ key: row.key.trim(), value: row.value.trim() })),
      secrets: rows.bindings.map((binding) =>
        binding.env.trim() === ""
          ? { secret: binding.secret }
          : { secret: binding.secret, env: binding.env.trim() },
      ),
      trigger,
      concurrency: yield* decodedText(ConcurrencyText, values.concurrency),
      maxAttempts: yield* decodedText(MaxAttemptsText, values.maxAttempts),
      dedupe: yield* decodedText(DedupePolicy, values.dedupe),
      enabled: rows.enabled,
    };
  });
