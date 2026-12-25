/**
 * Notifications: the secret holding a webhook URL (e.g. a Slack incoming
 * webhook) and which run outcomes POST to it. No secret means off.
 */
import type { NotifyOn } from "../../../domain/Notification.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import { CheckboxField, Cluster, type H } from "./formFields.ts";
import { SecretField } from "./secretFields.ts";

const OUTCOMES: ReadonlyArray<{ readonly outcome: NotifyOn; readonly label: string }> = [
  { outcome: "failed", label: "Failed" },
  { outcome: "interrupted", label: "Interrupted" },
];

export const NotifyFields = (h: H, view: FormView) => {
  const { notifyOn } = view.model.rows;
  return [
    SecretField(h, view, {
      field: "notifySecret",
      id: "notify-secret",
      label: "Webhook secret",
      none: "No notifications",
      hint: "Posts a message when a run fails. The secret holds the webhook URL, such as a Slack incoming webhook.",
    }).key("secret"),
    view.model.form.values.notifySecret !== "" &&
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
      ).key("outcomes"),
  ] as const;
};
