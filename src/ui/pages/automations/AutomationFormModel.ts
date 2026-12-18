/** The automation form page's messages, events and Model. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { Secret } from "../../../domain/Secret.ts";
import { SentryIssueEvent, SentryLevel } from "../../../domain/Trigger.ts";
import {
  AutomationValidation,
  emptyForm,
  emptyRows,
  FormField,
  FormRows,
} from "./automationForm.ts";

export const AutomationFormMessage = UiSchema.TaggedEnum({
  SucceededLoadAutomation: { automation: Automation },
  FailedLoadAutomation: { reason: Schema.String },
  SucceededLoadSecrets: { secrets: Schema.Array(Secret) },
  FailedLoadSecrets: { reason: Schema.String },
  UpdatedField: { field: FormField, value: Schema.String },
  ToggledEnabled: { enabled: Schema.Boolean },
  UpdatedEnvKey: { id: Schema.String, value: Schema.String },
  UpdatedEnvValue: { id: Schema.String, value: Schema.String },
  ClickedAddEnvRow: {},
  ClickedRemoveEnvRow: { id: Schema.String },
  ToggledSecret: { secret: Schema.String, selected: Schema.Boolean },
  UpdatedBindingEnv: { secret: Schema.String, value: Schema.String },
  ToggledOn: { event: SentryIssueEvent, selected: Schema.Boolean },
  ToggledLevel: { level: SentryLevel, selected: Schema.Boolean },
  ToggledUnhandledOnly: { selected: Schema.Boolean },
  UpdatedTagKey: { id: Schema.String, value: Schema.String },
  UpdatedTagValues: { id: Schema.String, value: Schema.String },
  ClickedAddTagRow: {},
  ClickedRemoveTagRow: { id: Schema.String },
  SubmittedAutomationForm: {},
  SucceededSaveAutomation: { automation: Automation },
  FailedSaveAutomation: { reason: Schema.String },
});
export type AutomationFormMessage = typeof AutomationFormMessage.Type;

export const AutomationFormEvents = UiSchema.TaggedEnum({ Saved: { automation: Automation } });

export const AutomationFormModel = Schema.Struct({
  /** The automation being edited, once loaded; null while creating. */
  editing: Schema.NullOr(Automation),
  loadError: Schema.NullOr(Schema.String),
  /** The secrets to choose from. */
  secrets: Schema.Array(Secret),
  secretsError: Schema.NullOr(Schema.String),
  form: AutomationValidation.State,
  rows: FormRows,
  /** The first problem in the rows, found on submit. */
  rowsError: Schema.NullOr(Schema.String),
  submitError: Schema.NullOr(Schema.String),
});
export type AutomationFormModel = typeof AutomationFormModel.Type;

export const initModel = (): AutomationFormModel => ({
  editing: null,
  loadError: null,
  secrets: [],
  secretsError: null,
  form: emptyForm(),
  rows: emptyRows(),
  rowsError: null,
  submitError: null,
});
