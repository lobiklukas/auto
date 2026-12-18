/**
 * The trigger: `http` (with an optional token secret) or Sentry (its client
 * secret, API token, base URL and every filter).
 */
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/input";
import {
  DEFAULT_SENTRY_BASE_URL,
  type SentryIssueEvent,
  SentryLevel,
} from "../../../domain/Trigger.ts";
import { AutomationFormMessage, type AutomationFormModel } from "./AutomationFormModel.ts";
import { Checkbox, Group, type H, SelectField, TextField } from "./formFields.ts";

const ISSUE_EVENTS: ReadonlyArray<{ readonly event: SentryIssueEvent; readonly label: string }> = [
  { event: "created", label: "New issues (issue created)" },
  { event: "regression", label: "Regressions (issue unresolved)" },
];

const secretChoices = (model: AutomationFormModel, none: string) => [
  { value: "", label: none },
  ...model.secrets.map((secret) => ({ value: secret.name, label: secret.name })),
];

const KindChoice = (h: H, model: AutomationFormModel, kind: "http" | "sentry", label: string) =>
  h.div.class("flex items-center gap-2").children(
    h.input
      .id(`trigger-${kind}`)
      .attrs({ type: "radio", name: "trigger-kind", value: kind })
      .class("size-4 accent-primary")
      .checked(model.form.values.trigger === kind)
      .on("change", () => AutomationFormMessage.UpdatedField({ field: "trigger", value: kind })),
    h.label.attr("for", `trigger-${kind}`).class("text-sm").children(label),
  );

const TagRows = (h: H, model: AutomationFormModel) =>
  h.div
    .class("flex flex-col gap-2")
    .attr("role", "group")
    .attr("aria-labelledby", "sentry-tags-label")
    .children(
      h.p.id("sentry-tags-label").class("text-sm font-medium").children("Tags"),
      h.p
        .class("text-xs text-muted-foreground")
        .children("Every tag listed must match; its values are comma-separated, any one matches."),
      h.div.class("flex flex-col gap-2").children(
        model.rows.tagRows.map((row, index) =>
          h.div
            .key(row.id)
            .class("grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-2")
            .children(
              h.input
                .class(inputClass)
                .attrs({ "aria-label": `Tag ${index + 1} name`, placeholder: "branch" })
                .value(row.key)
                .on("input", ({ value }) =>
                  AutomationFormMessage.UpdatedTagKey({ id: row.id, value }),
                ),
              h.input
                .class(inputClass)
                .attrs({ "aria-label": `Tag ${index + 1} values`, placeholder: "main, release" })
                .value(row.values)
                .on("input", ({ value }) =>
                  AutomationFormMessage.UpdatedTagValues({ id: row.id, value }),
                ),
              Button(h, {
                variant: "ghost",
                size: "sm",
                props: { type: "button" },
                onPress: AutomationFormMessage.ClickedRemoveTagRow({ id: row.id }),
              })
                .attr("aria-label", `Remove tag ${index + 1}`)
                .children("Remove"),
            ),
        ),
      ),
      h.div.children(
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { type: "button" },
          onPress: AutomationFormMessage.ClickedAddTagRow(),
        }).children("Add tag filter"),
      ),
    );

const SentryFilterFields = (h: H, model: AutomationFormModel) =>
  Group(
    h,
    "Sentry filters",
    h.div
      .class("flex flex-col gap-2")
      .attr("role", "group")
      .attr("aria-labelledby", "sentry-on-label")
      .children(
        h.p.id("sentry-on-label").class("text-sm font-medium").children("Issue webhooks"),
        ISSUE_EVENTS.map(({ event, label }) =>
          Checkbox(h, {
            id: `sentry-on-${event}`,
            label,
            checked: model.rows.on.includes(event),
            onChange: (selected) => AutomationFormMessage.ToggledOn({ event, selected }),
          }).key(event),
        ),
      ),
    TextField(h, model, {
      field: "projects",
      id: "sentry-projects",
      label: "Projects",
      placeholder: "pat-*, simo",
      hint: "Project slugs or globs, comma-separated; empty means every project.",
    }),
    TextField(h, model, {
      field: "environments",
      id: "sentry-environments",
      label: "Environments",
      placeholder: "ci, ci-v2",
      hint: "Comma-separated; empty means every environment.",
    }),
    h.div
      .class("flex flex-col gap-2")
      .attr("role", "group")
      .attr("aria-labelledby", "sentry-levels-label")
      .children(
        h.p.id("sentry-levels-label").class("text-sm font-medium").children("Levels"),
        h.div.class("flex flex-wrap gap-4").children(
          SentryLevel.literals.map((level) =>
            Checkbox(h, {
              id: `sentry-level-${level}`,
              label: level,
              checked: model.rows.levels.includes(level),
              onChange: (selected) => AutomationFormMessage.ToggledLevel({ level, selected }),
            }).key(level),
          ),
        ),
        h.p.class("text-xs text-muted-foreground").children("None checked means every level."),
      ),
    Checkbox(h, {
      id: "sentry-unhandled-only",
      label: "Unhandled errors only",
      checked: model.rows.unhandledOnly,
      onChange: (selected) => AutomationFormMessage.ToggledUnhandledOnly({ selected }),
    }),
    TextField(h, model, {
      field: "minEvents",
      id: "sentry-min-events",
      label: "Minimum events",
      placeholder: "1",
    }),
    TagRows(h, model),
  );

export const TriggerFields = (h: H, model: AutomationFormModel) =>
  Group(
    h,
    "Trigger",
    h.div
      .class("flex flex-wrap gap-4")
      .attr("role", "radiogroup")
      .attr("aria-label", "Trigger kind")
      .children(
        KindChoice(h, model, "http", "HTTP (any JSON body)"),
        KindChoice(h, model, "sentry", "Sentry issue webhooks"),
      ),
    model.form.values.trigger === "sentry"
      ? h.div.class("flex flex-col gap-3").children(
          SelectField(h, model, {
            field: "clientSecret",
            id: "sentry-client-secret",
            label: "Client secret",
            choices: secretChoices(model, "Choose a secret"),
            hint: "The Internal Integration's client secret: it signs each webhook.",
          }),
          SelectField(h, model, {
            field: "authToken",
            id: "sentry-auth-token",
            label: "API token",
            choices: secretChoices(model, "Choose a secret"),
            hint: "Reads the issue and its latest event (Issue & Event: read).",
          }),
          TextField(h, model, {
            field: "baseUrl",
            id: "sentry-base-url",
            label: "Sentry URL",
            placeholder: DEFAULT_SENTRY_BASE_URL,
          }),
          SentryFilterFields(h, model),
        )
      : SelectField(h, model, {
          field: "tokenSecret",
          id: "http-token-secret",
          label: "Token secret",
          choices: secretChoices(model, "None: the URL is the only secret"),
          hint: "When set, a request needs ?token= or the X-Auto-Token header with its value.",
        }),
  );
