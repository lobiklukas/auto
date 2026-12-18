/**
 * The root component's Schemas: its messages, its Model, and the create-form
 * validation (kept next to the Model because both are its state).
 */
import { Option, Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";
import {
  AutoDir,
  Automation,
  type AutomationInput,
  AutomationName,
  Concurrency,
  DEFAULT_CONCURRENCY,
  DEFAULT_DEDUPE,
  DEFAULT_MAX_ATTEMPTS,
  DedupePolicy,
  EnvName,
  type EnvVar,
  MAX_ATTEMPTS_LIMIT,
  MAX_AUTOMATION_NAME_CHARS,
  MAX_CONCURRENCY,
  MaxAttempts,
  RepoLocation,
} from "../domain/Automation.ts";
import { HookResponse } from "../domain/Delivery.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { Run, RunLogChunk, RunLogPage } from "../domain/Run.ts";

// FORM

// The rules are the domain Schemas the API decodes with; numbers come from text inputs.
const ConcurrencyText = Schema.NumberFromString.pipe(Schema.decodeTo(Concurrency));
const MaxAttemptsText = Schema.NumberFromString.pipe(Schema.decodeTo(MaxAttempts));

export const AutomationValidation = Validation.make({
  name: {
    required: "Name is required",
    rules: [
      Validation.Rule.fromSchema(AutomationName, (name) =>
        name.trim() === ""
          ? "Name is required"
          : `Name must be ${MAX_AUTOMATION_NAME_CHARS} characters or fewer`,
      ),
    ],
  },
  repo: {
    required: "Repository is required",
    rules: [Validation.Rule.fromSchema(RepoLocation, "Repository is required")],
  },
  ref: { rules: [] },
  autoDir: {
    rules: [Validation.Rule.fromSchema(AutoDir, "Use a relative folder inside the repository")],
  },
  concurrency: {
    rules: [
      Validation.Rule.fromSchema(
        ConcurrencyText,
        `Use a whole number from 1 to ${MAX_CONCURRENCY}`,
      ),
    ],
  },
  maxAttempts: {
    rules: [
      Validation.Rule.fromSchema(
        MaxAttemptsText,
        `Use a whole number from 1 to ${MAX_ATTEMPTS_LIMIT}`,
      ),
    ],
  },
  dedupe: { rules: [Validation.Rule.oneOf(DedupePolicy.literals)] },
});

type AutomationFormState = typeof AutomationValidation.State.Type;
type AutomationFormValues = AutomationFormState["values"];

export const FormField = Schema.Literals([
  "name",
  "repo",
  "ref",
  "autoDir",
  "concurrency",
  "maxAttempts",
  "dedupe",
]);
export type FormField = typeof FormField.Type;

export const emptyForm = (): AutomationFormState =>
  AutomationValidation.init({
    name: "",
    repo: "",
    ref: "",
    autoDir: ".auto",
    concurrency: String(DEFAULT_CONCURRENCY),
    maxAttempts: String(DEFAULT_MAX_ATTEMPTS),
    dedupe: DEFAULT_DEDUPE,
  });

/** The API input for validated form values; blank optional fields are left to the server's defaults. */
export const automationInput = (
  values: AutomationFormValues,
  env: ReadonlyArray<EnvVar>,
): AutomationInput => {
  const ref = values.ref.trim();
  const autoDir = values.autoDir.trim();
  const concurrency = Schema.decodeOption(ConcurrencyText)(values.concurrency.trim());
  const maxAttempts = Schema.decodeOption(MaxAttemptsText)(values.maxAttempts.trim());
  const dedupe = Schema.decodeUnknownOption(DedupePolicy)(values.dedupe);
  return {
    name: values.name.trim(),
    repo: values.repo.trim(),
    ...(ref === "" ? {} : { ref }),
    ...(autoDir === "" ? {} : { autoDir }),
    env,
    ...(concurrency._tag === "Some" ? { concurrency: concurrency.value } : {}),
    ...(maxAttempts._tag === "Some" ? { maxAttempts: maxAttempts.value } : {}),
    ...(dedupe._tag === "Some" ? { dedupe: dedupe.value } : {}),
  };
};

// MESSAGE

export const AppMessage = UiSchema.TaggedEnum({
  SucceededLoadAutomations: { automations: Schema.Array(Automation) },
  FailedLoadAutomations: { reason: Schema.String },
  ClickedRefreshAutomations: {},
  SucceededLoadRuns: { automationId: Schema.NullOr(AutomationId), runs: Schema.Array(Run) },
  FailedLoadRuns: { reason: Schema.String },
  ClickedRefreshRuns: {},
  ChangedRunFilter: { value: Schema.String },
  UpdatedField: { field: FormField, value: Schema.String },
  UpdatedEnvKey: { id: Schema.String, value: Schema.String },
  UpdatedEnvValue: { id: Schema.String, value: Schema.String },
  ClickedAddEnvRow: {},
  ClickedRemoveEnvRow: { id: Schema.String },
  SubmittedAutomationForm: {},
  SucceededCreateAutomation: { automation: Automation },
  FailedCreateAutomation: { reason: Schema.String },
  ClickedDeleteAutomation: { id: AutomationId },
  SucceededDeleteAutomation: { id: AutomationId },
  FailedDeleteAutomation: { reason: Schema.String },
  ClickedTriggerRun: { automationId: AutomationId },
  SucceededTriggerRun: { response: HookResponse },
  FailedTriggerRun: { reason: Schema.String },
  ClickedRun: { id: RunId },
  SucceededLoadRunDetail: { run: Run, logs: RunLogPage },
  FailedLoadRunDetail: { reason: Schema.String },
  TickedRunPoll: {},
  ClickedCancelRun: { id: RunId },
  SucceededCancelRun: { run: Run },
  FailedCancelRun: { reason: Schema.String },
  ClickedRetryRun: { id: RunId },
  SucceededRetryRun: { run: Run },
  FailedRetryRun: { reason: Schema.String },
});
export type AppMessage = typeof AppMessage.Type;

// MODEL

const EnvRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  value: Schema.String,
});
type EnvRow = typeof EnvRow.Type;

export const AppModel = Schema.Struct({
  automations: Schema.Array(Automation),
  automationsError: Schema.NullOr(Schema.String),
  runs: Schema.Array(Run),
  runsError: Schema.NullOr(Schema.String),
  runFilter: Schema.NullOr(AutomationId),
  selectedRunId: Schema.NullOr(RunId),
  /** The selected run as last fetched, and the log chunks read so far. */
  runDetail: Schema.NullOr(Run),
  logs: Schema.Array(RunLogChunk),
  /** The selected run is finished and every chunk is read: polling stops. */
  logsDone: Schema.Boolean,
  runDetailError: Schema.NullOr(Schema.String),
  form: AutomationValidation.State,
  envRows: Schema.Array(EnvRow),
  nextEnvRowId: Schema.Int,
  envError: Schema.NullOr(Schema.String),
  submitError: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
export type AppModel = typeof AppModel.Type;

export const initModel = (): AppModel => ({
  automations: [],
  automationsError: null,
  runs: [],
  runsError: null,
  runFilter: null,
  selectedRunId: null,
  runDetail: null,
  logs: [],
  logsDone: false,
  runDetailError: null,
  form: emptyForm(),
  envRows: [],
  nextEnvRowId: 0,
  envError: null,
  submitError: null,
  notice: null,
});

/** The last log `seq` the Model holds; the next poll asks for chunks after it. */
export const logCursor = (model: AppModel): number => model.logs.at(-1)?.seq ?? 0;

export const validateEnvRows = (
  rows: ReadonlyArray<EnvRow>,
): { readonly rows: ReadonlyArray<EnvVar>; readonly error: string | null } => {
  const trimmed = rows
    .map((row) => ({ key: row.key.trim(), value: row.value.trim() }))
    .filter((row) => row.key !== "" || row.value !== "");
  if (trimmed.some((row) => row.key === "")) {
    return { rows: trimmed, error: "Every environment variable needs a key." };
  }
  if (trimmed.some((row) => Option.isNone(Schema.decodeOption(EnvName)(row.key)))) {
    return {
      rows: trimmed,
      error:
        "Environment variable keys are letters, digits and underscores, not starting with a digit.",
    };
  }
  const keys = new Set(trimmed.map((row) => row.key));
  if (keys.size !== trimmed.length) {
    return { rows: trimmed, error: "Environment variable keys must be unique." };
  }
  return { rows: trimmed, error: null };
};
