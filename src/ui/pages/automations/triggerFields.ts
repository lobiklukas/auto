/**
 * The trigger: `http` (with an optional token secret) or Sentry (its client
 * secret, API token, base URL and every filter). A list filter is "any"
 * until it is set; a set one matches only what it lists.
 */
import {
  DEFAULT_SENTRY_BASE_URL,
  type SentryIssueEvent,
  SentryLevel,
} from "../../../domain/Trigger.ts";
import type { SentryListFilter } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import { Checkbox, Group, type H, KeyValueRows, SelectField, TextField } from "./formFields.ts";
import { secretOptions } from "./secretFields.ts";

const ISSUE_EVENTS: ReadonlyArray<{ readonly event: SentryIssueEvent; readonly label: string }> = [
  { event: "created", label: "New issues (issue created)" },
  { event: "regression", label: "Regressions (issue unresolved)" },
];

const KindChoice = (h: H, view: FormView, kind: "http" | "sentry", label: string) =>
  h.div.class("flex items-center gap-2").children(
    h.input
      .id(`trigger-${kind}`)
      .attrs({ type: "radio", name: "trigger-kind", value: kind })
      .class("size-4 accent-primary")
      .checked(view.model.form.values.trigger === kind)
      .on("change", () => AutomationFormMessage.UpdatedField({ field: "trigger", value: kind })),
    h.label.attr("for", `trigger-${kind}`).class("text-sm").children(label),
  );

/** "Any …" for a list filter: unchecking it sets the filter, to what is listed below it. */
const AnyToggle = (h: H, view: FormView, filter: SentryListFilter, label: string) =>
  Checkbox(h, {
    id: `sentry-any-${filter}`,
    label,
    checked: !view.model.rows.setFilters.includes(filter),
    onChange: (any) => AutomationFormMessage.ToggledListFilter({ filter, set: !any }),
  });

const isSet = (view: FormView, filter: SentryListFilter) =>
  view.model.rows.setFilters.includes(filter);

const SentryFilterFields = (h: H, view: FormView) => {
  const { model } = view;
  return Group(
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
    h.div.class("flex flex-col gap-2").children(
      AnyToggle(h, view, "projects", "Any project"),
      isSet(view, "projects") &&
        TextField(h, view, {
          field: "projects",
          id: "sentry-projects",
          label: "Projects",
          placeholder: "pat-*, simo",
          hint: "Project slugs or globs, comma-separated; none listed matches nothing.",
        }),
    ),
    h.div.class("flex flex-col gap-2").children(
      AnyToggle(h, view, "environments", "Any environment"),
      isSet(view, "environments") &&
        TextField(h, view, {
          field: "environments",
          id: "sentry-environments",
          label: "Environments",
          placeholder: "ci, ci-v2",
          hint: "Comma-separated; none listed matches nothing.",
        }),
    ),
    h.div
      .class("flex flex-col gap-2")
      .attr("role", "group")
      .attr("aria-labelledby", "sentry-levels-label")
      .children(
        h.p.id("sentry-levels-label").class("text-sm font-medium").children("Levels"),
        AnyToggle(h, view, "levels", "Any level"),
        isSet(view, "levels") &&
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
        isSet(view, "levels") &&
          h.p.class("text-xs text-muted-foreground").children("None checked matches nothing."),
      ),
    Checkbox(h, {
      id: "sentry-unhandled-only",
      label: "Unhandled errors only",
      checked: model.rows.unhandledOnly,
      onChange: (selected) => AutomationFormMessage.ToggledUnhandledOnly({ selected }),
    }),
    TextField(h, view, {
      field: "minEvents",
      id: "sentry-min-events",
      label: "Minimum events",
      placeholder: "1",
    }),
    h.div
      .class("flex flex-col gap-2")
      .attr("role", "group")
      .attr("aria-labelledby", "sentry-tags-label")
      .children(
        h.p.id("sentry-tags-label").class("text-sm font-medium").children("Tags"),
        h.p
          .class("text-xs text-muted-foreground")
          .children(
            "Every tag listed must have one of its values (comma-separated); a tag with none matches nothing.",
          ),
        KeyValueRows(h, view, {
          list: "tags",
          noun: "Tag",
          columns: { key: "name", value: "values" },
          placeholders: { key: "branch", value: "main, release" },
          add: "Add tag filter",
        }),
      ),
  );
};

export const TriggerFields = (h: H, view: FormView) => {
  const { values } = view.model.form;
  return Group(
    h,
    "Trigger",
    h.div
      .class("flex flex-wrap gap-4")
      .attr("role", "radiogroup")
      .attr("aria-label", "Trigger kind")
      .children(
        KindChoice(h, view, "http", "HTTP (any JSON body)"),
        KindChoice(h, view, "sentry", "Sentry issue webhooks"),
      ),
    values.trigger === "sentry"
      ? h.div.class("flex flex-col gap-3").children(
          SelectField(h, view, {
            field: "clientSecret",
            id: "sentry-client-secret",
            label: "Client secret",
            choices: secretOptions(view.secrets, values.clientSecret, "Choose a secret"),
            required: true,
            hint: "The Internal Integration's client secret: it signs each webhook.",
          }),
          SelectField(h, view, {
            field: "authToken",
            id: "sentry-auth-token",
            label: "API token",
            choices: secretOptions(view.secrets, values.authToken, "Choose a secret"),
            required: true,
            hint: "Reads the issue and its latest event (Issue & Event: read).",
          }),
          TextField(h, view, {
            field: "baseUrl",
            id: "sentry-base-url",
            label: "Sentry URL",
            placeholder: DEFAULT_SENTRY_BASE_URL,
          }),
          SentryFilterFields(h, view),
        )
      : SelectField(h, view, {
          field: "tokenSecret",
          id: "http-token-secret",
          label: "Token secret",
          choices: secretOptions(
            view.secrets,
            values.tokenSecret,
            "None: the URL is the only secret",
          ),
          hint: "When set, a request needs ?token= or the X-Auto-Token header with its value.",
        }),
  );
};
