/**
 * The automation form's state and how it maps to and from an automation. The
 * text fields are a `Validation` (the domain Schemas are its rules); the rows
 * (env, secret bindings, tag filters), the toggles and the schedule's rhythm
 * are plain state, whose problems `rowErrors` finds per input. What only the server can check
 * (bindings against existing secrets, env name clashes) comes back as its
 * error. `formOf` then `automationInputOf` gives back the same automation.
 */
import { DateTime, Option, Result, Schema } from "effect";
import { Validation } from "effect/ui";
import {
  AutoDir,
  type Automation,
  AutomationInput,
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
import { DEFAULT_NOTIFY_ON, NotifyOn } from "../../../domain/Notification.ts";
import { CronExpression, parseCron, scheduleFires, Timezone } from "../../../domain/Schedule.ts";
import {
  MinEvents,
  SentryBaseUrl,
  SentryIssueEvent,
  SentryLevel,
  type SentryTrigger,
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
  "notifySecret",
  "clientSecret",
  "authToken",
  "baseUrl",
  "projects",
  "environments",
  "minEvents",
  "cron",
  "timezone",
]);
export type FormField = typeof FormField.Type;

type TriggerChoice = { readonly trigger: string };

const isSentry = (values: TriggerChoice): boolean => values.trigger === "sentry";
const isSchedule = (values: TriggerChoice): boolean => values.trigger === "schedule";

/** A rule of a trigger kind's field, which the other trigger kinds leave alone. */
const whenTrigger = (
  kind: string,
  [holds, message]: Validation.Rule<string>,
): Validation.Rule<string, TriggerChoice> => [
  (value, values) => values.trigger !== kind || holds(value, values),
  message,
];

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
  notifySecret: { rules: [] },
  clientSecret: {
    required: (values: TriggerChoice) => isSentry(values) && "Choose the client secret",
  },
  authToken: { required: (values: TriggerChoice) => isSentry(values) && "Choose the API token" },
  baseUrl: {
    rules: [
      whenTrigger(
        "sentry",
        Rule.fromSchema(SentryBaseUrl, "Use an http(s) URL, e.g. https://sentry.io"),
      ),
    ],
  },
  projects: { rules: [] },
  environments: { rules: [] },
  minEvents: {
    rules: [
      whenTrigger("sentry", Rule.fromSchema(MinEventsText, "Use a whole number of 1 or more")),
    ],
  },
  cron: {
    required: (values: TriggerChoice) => isSchedule(values) && "Cron expression is required",
    rules: [
      whenTrigger(
        "schedule",
        Rule.fromSchema(CronExpression, "Use a cron expression, e.g. 0 3 * * *"),
      ),
    ],
  },
  timezone: {
    rules: [
      whenTrigger(
        "schedule",
        Rule.fromSchema(Timezone, "Use an IANA timezone, e.g. UTC or Europe/Berlin"),
      ),
    ],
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

/** How a schedule repeats; `custom` is any cron expression the others can't say. */
export const Rhythm = Schema.Literals(["hour", "day", "week", "custom"]);
export type Rhythm = typeof Rhythm.Type;

/** When the schedule fires within its rhythm; each rhythm reads what it needs. */
export const ScheduleSlot = Schema.Struct({
  /** The minute of an hourly schedule, `0` to `59`. */
  minute: Schema.String,
  /** The time of a daily or weekly one, `03:00`; blank while it is cleared. */
  time: Schema.String,
  /** The weekday of a weekly one, `0` (Sunday) to `6`. */
  day: Schema.String,
});
export type ScheduleSlot = typeof ScheduleSlot.Type;

export const SlotField = Schema.Literals(["minute", "time", "day"]);
export type SlotField = typeof SlotField.Type;

/** Everything the form holds besides the text fields. */
export const FormRows = Schema.Struct({
  rhythm: Rhythm,
  slot: ScheduleSlot,
  enabled: Schema.Boolean,
  env: Schema.Array(KeyValueRow),
  bindings: Schema.Array(BindingRow),
  notifyOn: Schema.Array(NotifyOn),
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

const DEFAULT_SLOT: ScheduleSlot = { minute: "0", time: "03:00", day: "1" };

/** The cron expression of a rhythm's slot; blank while its time is, so the field reads as missing. */
export const cronOf = (rhythm: Exclude<Rhythm, "custom">, slot: ScheduleSlot): string => {
  if (rhythm === "hour") return `${slot.minute} * * * *`;
  const [hour, minute] = slot.time.split(":");
  if (hour === undefined || hour === "" || minute === undefined) return "";
  return `${Number(minute)} ${Number(hour)} * * ${rhythm === "week" ? slot.day : "*"}`;
};

const PLAIN_CRON = /^(\d{1,2}) (\d{1,2}|\*) \* \* ([0-6]|\*)$/;

const padded = (value: string): string => value.padStart(2, "0");

/**
 * The rhythm a cron expression says, with its slot. Only an expression that
 * `cronOf` writes back unchanged has one; any other is `custom`, so opening
 * and saving an automation never rewrites its schedule.
 */
export const rhythmOf = (
  cron: string,
): { readonly rhythm: Rhythm; readonly slot: ScheduleSlot } => {
  const [, minute, hour, day] = PLAIN_CRON.exec(cron) ?? [];
  if (minute !== undefined && hour !== undefined && day !== undefined) {
    const rhythm = hour === "*" ? "hour" : day === "*" ? "day" : "week";
    const slot =
      rhythm === "hour"
        ? { ...DEFAULT_SLOT, minute }
        : {
            ...DEFAULT_SLOT,
            time: `${padded(hour)}:${padded(minute)}`,
            ...(rhythm === "week" ? { day } : {}),
          };
    const valid = Number(minute) < 60 && (hour === "*" || Number(hour) < 24);
    if (valid && cronOf(rhythm, slot) === cron) return { rhythm, slot };
  }
  return { rhythm: "custom", slot: DEFAULT_SLOT };
};

/** The reader's IANA timezone, which a new schedule starts from; blank (UTC) when the browser hides it. */
const localTimezone = (): string => {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return Option.isSome(Schema.decodeOption(Timezone)(zone)) ? zone : "";
};

/** The name a repository suggests: its last path segment, `api` for `git@github.com:acme/api.git`. */
export const nameFromRepo = (repo: string): string =>
  (
    repo
      .trim()
      .replace(/\/+$/, "")
      .replace(/\.git$/, "")
      .split(/[/:]/)
      .at(-1) ?? ""
  )
    .replace(/^[.~]+$/, "")
    .slice(0, MAX_AUTOMATION_NAME_CHARS);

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
  notifySecret: "",
  clientSecret: "",
  authToken: "",
  baseUrl: "",
  projects: "",
  environments: "",
  minEvents: "",
  cron: "",
  timezone: "",
};

/** A new automation: a schedule, once chosen, starts as every night in the reader's timezone. */
export const emptyForm = (): AutomationFormState =>
  AutomationValidation.init({
    ...emptyValues,
    cron: cronOf("day", DEFAULT_SLOT),
    timezone: localTimezone(),
  });

export const emptyRows = (): FormRows => ({
  rhythm: "day",
  slot: DEFAULT_SLOT,
  enabled: true,
  env: [],
  bindings: [],
  notifyOn: [...DEFAULT_NOTIFY_ON],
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
      notifySecret: automation.notify?.secret ?? "",
      clientSecret: trigger.kind === "sentry" ? trigger.clientSecret : "",
      authToken: trigger.kind === "sentry" ? trigger.authToken : "",
      baseUrl: trigger.kind === "sentry" ? (trigger.baseUrl ?? "") : "",
      projects: joined(filters?.projects),
      environments: joined(filters?.environments),
      minEvents: filters?.minEvents === undefined ? "" : String(filters.minEvents),
      cron: trigger.kind === "schedule" ? trigger.cron : cronOf("day", DEFAULT_SLOT),
      timezone: trigger.kind === "schedule" ? (trigger.timezone ?? "") : localTimezone(),
    }),
    rows: {
      ...(trigger.kind === "schedule"
        ? rhythmOf(trigger.cron)
        : { rhythm: "day", slot: DEFAULT_SLOT }),
      enabled: automation.enabled,
      env: keyValueRows(
        automation.env.map((variable) => [variable.key, variable.value]),
        0,
      ),
      bindings: automation.secrets.map((binding) => ({
        secret: binding.secret,
        env: binding.env ?? "",
      })),
      notifyOn: automation.notify?.on ?? [...DEFAULT_NOTIFY_ON],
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

/** The next `count` fire times of the schedule the fields describe, or why it is invalid. */
export const schedulePreview = (
  values: Pick<AutomationFormValues, "cron" | "timezone">,
  from: DateTime.DateTime.Input,
  count = 3,
): Result.Result<ReadonlyArray<string>, string> =>
  Result.match(parseCron(values.cron, values.timezone), {
    onFailure: (message) => Result.fail(`Invalid schedule: ${message}`),
    onSuccess: (cron) => Result.succeed(scheduleFires(cron, from, count)),
  });

/** The levels a filter lets through: all of them until it is set. */
export const levelsOf = (rows: FormRows): ReadonlyArray<SentryLevel> =>
  rows.setFilters.includes("levels") ? rows.levels : SentryLevel.literals;

/** `level` checked or not. Every level checked is no filter; none checked is one that matches nothing. */
export const withLevel = (rows: FormRows, level: SentryLevel, selected: boolean): FormRows => {
  const current = levelsOf(rows);
  const levels = SentryLevel.literals.filter((each) =>
    each === level ? selected : current.includes(each),
  );
  return levels.length === SentryLevel.literals.length
    ? withFilter({ ...rows, levels: [] }, "levels", false)
    : withFilter({ ...rows, levels }, "levels", true);
};

/** A list filter set, or left out so that every value matches. */
export const withFilter = (rows: FormRows, filter: SentryListFilter, set: boolean): FormRows => ({
  ...rows,
  setFilters: SentryListFilter.literals.filter((each) =>
    each === filter ? set : rows.setFilters.includes(each),
  ),
});

/** A Sentry filter narrows which issues count, so the form shows them all. */
export const narrows = (values: AutomationFormValues, rows: FormRows): boolean =>
  rows.setFilters.length > 0 ||
  rows.tags.length > 0 ||
  rows.unhandledOnly ||
  values.minEvents.trim() !== "";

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

/** A number typed in a text field: its `Validation` rule checked that it decodes. */
const typedNumber = (text: string): number => Number(text.trim());

const scheduleTriggerOf = (values: AutomationFormValues) => ({
  kind: "schedule" as const,
  cron: values.cron,
  ...(values.timezone.trim() === "" ? {} : { timezone: values.timezone }),
});

const sentryTriggerOf = (
  values: AutomationFormValues,
  rows: FormRows,
): typeof SentryTrigger.Encoded => {
  const isSet = (filter: SentryListFilter) => rows.setFilters.includes(filter);
  const tags = filledRows(rows.tags).map((row) => [row.key.trim(), splitList(row.value)] as const);
  return {
    kind: "sentry",
    clientSecret: values.clientSecret,
    authToken: values.authToken,
    ...(values.baseUrl.trim() === "" ? {} : { baseUrl: values.baseUrl }),
    filters: {
      on: rows.on,
      ...(isSet("projects") ? { projects: splitList(values.projects) } : {}),
      ...(isSet("environments") ? { environments: splitList(values.environments) } : {}),
      ...(tags.length === 0 ? {} : { tags: Object.fromEntries(tags) }),
      ...(isSet("levels") ? { levels: rows.levels } : {}),
      ...(rows.unhandledOnly ? { unhandledOnly: true } : {}),
      ...(values.minEvents.trim() === "" ? {} : { minEvents: typedNumber(values.minEvents) }),
    },
  };
};

/** Every field of the automation the form describes, not checked yet (`dedupe` is a select's text). */
const fieldsOf = (values: AutomationFormValues, rows: FormRows) => ({
  name: values.name,
  repo: values.repo,
  ref: values.ref.trim() === "" ? null : values.ref,
  autoDir: values.autoDir.trim() === "" ? DEFAULT_AUTO_DIR : values.autoDir,
  env: filledRows(rows.env).map((row) => ({ key: row.key.trim(), value: row.value.trim() })),
  secrets: rows.bindings.map((binding) =>
    binding.env.trim() === ""
      ? { secret: binding.secret }
      : { secret: binding.secret, env: binding.env.trim() },
  ),
  trigger: isSentry(values)
    ? sentryTriggerOf(values, rows)
    : isSchedule(values)
      ? scheduleTriggerOf(values)
      : {
          kind: "http",
          ...(values.tokenSecret === "" ? {} : { tokenSecret: values.tokenSecret }),
        },
  notify: values.notifySecret === "" ? null : { secret: values.notifySecret, on: rows.notifyOn },
  concurrency: typedNumber(values.concurrency),
  maxAttempts: typedNumber(values.maxAttempts),
  dedupe: values.dedupe,
  enabled: rows.enabled,
});

/**
 * The whole automation the form describes (create and edit send every
 * field), decoded once by the domain's `AutomationInput`, or why it does not
 * decode. The form checks `rowErrors` first, to show each on its input.
 */
export const automationInputOf = (
  values: AutomationFormValues,
  rows: FormRows,
): Result.Result<AutomationInput, string> =>
  Schema.decodeUnknownResult(AutomationInput)(fieldsOf(values, rows)).pipe(
    Result.mapError((error) => error.message),
  );

/** Indented JSON with each list of strings on one line. */
const readableJson = (value: unknown, indent = ""): string => {
  const inner = `${indent}  `;
  const block = (open: string, lines: ReadonlyArray<string>, close: string) =>
    lines.length === 0
      ? `${open}${close}`
      : `${open}\n${lines.map((line) => `${inner}${line}`).join(",\n")}\n${indent}${close}`;
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === "string")
      ? `[${value.map((item) => JSON.stringify(item)).join(", ")}]`
      : block(
          "[",
          value.map((item) => readableJson(item, inner)),
          "]",
        );
  }
  return typeof value === "object" && value !== null
    ? block(
        "{",
        Object.entries(value).map(
          ([key, item]) => `${JSON.stringify(key)}: ${readableJson(item, inner)}`,
        ),
        "}",
      )
    : JSON.stringify(value);
};

/**
 * The form as the `automation.json` that `auto automations apply -f` reads: a
 * field at its default is left out, as the CLI fills it in the same way.
 */
export const specOf = (values: AutomationFormValues, rows: FormRows): string => {
  const { name, repo, ref, autoDir, trigger, env, secrets, notify, ...policy } = fieldsOf(
    values,
    rows,
  );
  return readableJson({
    name,
    repo,
    ...(ref === null ? {} : { ref }),
    ...(autoDir === DEFAULT_AUTO_DIR ? {} : { autoDir }),
    trigger,
    ...(env.length === 0 ? {} : { env }),
    ...(secrets.length === 0 ? {} : { secrets }),
    ...(notify === null ? {} : { notify }),
    ...(policy.concurrency === DEFAULT_CONCURRENCY ? {} : { concurrency: policy.concurrency }),
    ...(policy.maxAttempts === DEFAULT_MAX_ATTEMPTS ? {} : { maxAttempts: policy.maxAttempts }),
    ...(policy.dedupe === DEFAULT_DEDUPE ? {} : { dedupe: policy.dedupe }),
    ...(policy.enabled ? {} : { enabled: false }),
  });
};

/** What the automation cannot be saved without and does not have yet, in the form's order. */
export const missingOf = (values: AutomationFormValues): ReadonlyArray<string> =>
  [
    { needed: isSentry(values), value: values.clientSecret, label: "the client secret" },
    { needed: isSentry(values), value: values.authToken, label: "the API token" },
    { needed: isSchedule(values), value: values.cron, label: "a time" },
    { needed: true, value: values.repo, label: "a repository" },
    { needed: true, value: values.name, label: "a name" },
  ].flatMap(({ needed, value, label }) => (needed && value.trim() === "" ? [label] : []));
