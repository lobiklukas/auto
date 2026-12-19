/** The automation form's messages, events and Model, and what its views read. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { NotifyOn } from "../../../domain/Notification.ts";
import type { Secret } from "../../../domain/Secret.ts";
import { SentryIssueEvent, SentryLevel } from "../../../domain/Trigger.ts";
import {
  AutomationValidation,
  FormField,
  FormRows,
  KeyValueList,
  RowColumn,
  type RowErrors,
  SentryListFilter,
} from "./automationFormState.ts";

export const AutomationFormMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: FormField, value: Schema.String },
  ToggledEnabled: { enabled: Schema.Boolean },
  UpdatedRow: {
    list: KeyValueList,
    id: Schema.String,
    column: RowColumn,
    value: Schema.String,
  },
  ClickedAddRow: { list: KeyValueList },
  ClickedRemoveRow: { list: KeyValueList, id: Schema.String },
  ToggledSecret: { secret: Schema.String, selected: Schema.Boolean },
  UpdatedBindingEnv: { secret: Schema.String, value: Schema.String },
  ToggledNotifyOn: { outcome: NotifyOn, selected: Schema.Boolean },
  ToggledOn: { event: SentryIssueEvent, selected: Schema.Boolean },
  ToggledListFilter: { filter: SentryListFilter, set: Schema.Boolean },
  ToggledLevel: { level: SentryLevel, selected: Schema.Boolean },
  ToggledUnhandledOnly: { selected: Schema.Boolean },
  SubmittedAutomationForm: {},
  SucceededSaveAutomation: { automation: Automation },
  FailedSaveAutomation: { reason: Schema.String },
});
export type AutomationFormMessage = typeof AutomationFormMessage.Type;

/** `Saved` carries the automation as the API stored it. */
export const AutomationFormEvents = UiSchema.TaggedEnum({ Saved: { automation: Automation } });

export const AutomationFormModel = Schema.Struct({
  form: AutomationValidation.State,
  rows: FormRows,
  submitError: Schema.NullOr(Schema.String),
});
export type AutomationFormModel = typeof AutomationFormModel.Type;

/**
 * What the form's views read: the Model, its text fields as validated once
 * per render, the secrets to choose from, and each row's problem.
 */
export type FormView = {
  readonly model: AutomationFormModel;
  readonly fields: ReturnType<typeof AutomationValidation.validate>["fields"];
  readonly secrets: ReadonlyArray<Secret>;
  readonly secretsError: string | null;
  /** Empty until a submit was tried, as the text fields' errors are. */
  readonly rowErrors: RowErrors;
};
