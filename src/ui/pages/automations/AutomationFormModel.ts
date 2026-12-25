/** The automation form's messages, events and Model, and what its views read. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { NotifyOn } from "../../../domain/Notification.ts";
import { Secret } from "../../../domain/Secret.ts";
import { SentryIssueEvent, SentryLevel } from "../../../domain/Trigger.ts";
import {
  AutomationValidation,
  FormField,
  FormRows,
  KeyValueList,
  Rhythm,
  RowColumn,
  type RowErrors,
  SentryListFilter,
  SlotField,
} from "./automationFormState.ts";

/** What a new secret is for: a binding, or the field that asked for it. */
export const SecretTarget = Schema.Literals([
  "bindings",
  "tokenSecret",
  "clientSecret",
  "authToken",
  "notifySecret",
]);
export type SecretTarget = typeof SecretTarget.Type;

/** The parts that start folded to one line saying what they are set to. */
export const FormPart = Schema.Literals(["filters", "runs"]);
export type FormPart = typeof FormPart.Type;

export const PreviewTab = Schema.Literals(["does", "spec", "cli"]);
export type PreviewTab = typeof PreviewTab.Type;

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
  /** Drops a filter stored as an empty list, which matches nothing. */
  ClickedClearFilter: { filter: SentryListFilter },
  ToggledLevel: { level: SentryLevel, selected: Schema.Boolean },
  ToggledUnhandledOnly: { selected: Schema.Boolean },
  PickedRhythm: { rhythm: Rhythm },
  UpdatedSlot: { field: SlotField, value: Schema.String },
  ClickedShowPart: { part: FormPart },
  SelectedPreview: { tab: PreviewTab },
  RequestedNewSecret: { target: SecretTarget },
  RequestedCloseNewSecret: {},
  CreatedSecret: { secret: Secret },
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
  /** The parts that are unfolded. */
  shown: Schema.Array(FormPart),
  preview: PreviewTab,
  /** What the "New secret" sheet creates one for, while it is open. */
  newSecretFor: Schema.NullOr(SecretTarget),
});
export type AutomationFormModel = typeof AutomationFormModel.Type;

/**
 * What the form's views read: the automation being edited, the Model, its text fields as validated once
 * per render, the secrets to choose from, and each row's problem.
 */
export type FormView = {
  /** Null while creating one. */
  readonly automation: Automation | null;
  readonly model: AutomationFormModel;
  readonly fields: ReturnType<typeof AutomationValidation.validate>["fields"];
  readonly secrets: ReadonlyArray<Secret>;
  readonly secretsError: string | null;
  /** Empty until a submit was tried, as the text fields' errors are. */
  readonly rowErrors: RowErrors;
};
