/**
 * Notifications: the secret holding a webhook URL (e.g. a Slack incoming
 * webhook) and which run outcomes POST to it. No secret means off.
 */
import type { NotifyOn } from "../../../domain/Notification.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import { CheckboxField, Cluster, type H, Section, SelectField } from "./formFields.ts";
import { secretOptions } from "./secretFields.ts";

const OUTCOMES: ReadonlyArray<{ readonly outcome: NotifyOn; readonly label: string }> = [
  { outcome: "failed", label: "Failed" },
  { outcome: "interrupted", label: "Interrupted" },
];

export const NotifyFields = (h: H, view: FormView) => {
  const { values } = view.model.form;
  const { notifyOn } = view.model.rows;
  return Section(
    h,
    {
      id: "automation-notifications",
      title: "Notifications",
      description:
        "POST a JSON message to a webhook when a run ends failed or interrupted. The message includes the run's result and error.",
    },
    SelectField(h, view, {
      field: "notifySecret",
      id: "notify-secret",
      label: "Webhook secret",
      choices: secretOptions(view.secrets, values.notifySecret, "None"),
      hint: "The secret holds the webhook URL to POST to, e.g. a Slack incoming webhook.",
    }),
    values.notifySecret !== "" &&
      Cluster(
        h,
        "Notify on",
        ...OUTCOMES.map(({ outcome, label }) =>
          CheckboxField(h, {
            id: `notify-on-${outcome}`,
            label,
            checked: notifyOn.includes(outcome),
            onChange: (selected) => AutomationFormMessage.ToggledNotifyOn({ outcome, selected }),
          }).key(outcome),
        ),
      ),
  );
};
