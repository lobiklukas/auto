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
import { checkboxClass } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { SentryListFilter } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import {
  Checkbox,
  ClusterLabel,
  Group,
  type H,
  KeyValueRows,
  Section,
  SelectField,
  TextField,
} from "./formFields.ts";
import { secretOptions } from "./secretFields.ts";

const ISSUE_EVENTS: ReadonlyArray<{ readonly event: SentryIssueEvent; readonly label: string }> = [
  { event: "created", label: "New issues (issue created)" },
  { event: "regression", label: "Regressions (issue unresolved)" },
];

/**
 * One trigger kind as a bordered tile around its native radio; the selected
 * tile has a white border. The label alone names the radio, the line under it
 * describes it, and the label stretches over the tile so all of it clicks.
 */
const KindChoice = (
  h: H,
  view: FormView,
  options: { readonly kind: "http" | "sentry"; readonly label: string; readonly detail: string },
) => {
  const { kind } = options;
  const id = `trigger-${kind}`;
  const selected = view.model.form.values.trigger === kind;
  return h.div
    .class(
      cn(
        "relative flex items-start gap-3 rounded-md border bg-background px-4 py-3.5 transition-colors duration-150 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        selected ? "border-foreground" : "border-border-strong hover:border-white/25",
      ),
    )
    .children(
      h.input
        .id(id)
        .attrs({
          type: "radio",
          name: "trigger-kind",
          value: kind,
          "aria-describedby": `${id}-description`,
        })
        .class(checkboxClass, "relative z-10 mt-0.5 focus-visible:outline-none")
        .checked(selected)
        .on("change", () => AutomationFormMessage.UpdatedField({ field: "trigger", value: kind })),
      h.div
        .class("flex min-w-0 flex-col gap-1")
        .children(
          h.label
            .attr("for", id)
            .class(
              "cursor-pointer text-sm font-medium text-foreground after:absolute after:inset-0",
            )
            .children(options.label),
          h.p
            .id(`${id}-description`)
            .class("text-[13px] text-pretty text-muted-foreground")
            .children(options.detail),
        ),
    );
};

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
    h.div.class("grid gap-x-8 gap-y-6 sm:grid-cols-2").children(
      h.div
        .class("flex flex-col gap-2.5")
        .attr("role", "group")
        .attr("aria-labelledby", "sentry-on-label")
        .children(
          ClusterLabel(h, "sentry-on-label", "Issue webhooks"),
          ISSUE_EVENTS.map(({ event, label }) =>
            Checkbox(h, {
              id: `sentry-on-${event}`,
              label,
              checked: model.rows.on.includes(event),
              onChange: (selected) => AutomationFormMessage.ToggledOn({ event, selected }),
            }).key(event),
          ),
        ),
      h.div
        .class("flex flex-col gap-2.5")
        .attr("role", "group")
        .attr("aria-labelledby", "sentry-levels-label")
        .children(
          ClusterLabel(h, "sentry-levels-label", "Levels"),
          AnyToggle(h, view, "levels", "Any level"),
          isSet(view, "levels") &&
            h.div.class("flex flex-wrap gap-x-4 gap-y-2.5 pl-6.5").children(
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
            h.p
              .class("pl-6.5 text-[13px] text-muted-foreground")
              .children("None checked matches nothing."),
        ),
      h.div.class("flex min-w-0 flex-col gap-3").children(
        AnyToggle(h, view, "projects", "Any project"),
        isSet(view, "projects") &&
          TextField(h, view, {
            field: "projects",
            id: "sentry-projects",
            label: "Projects",
            placeholder: "pat-*, simo",
            hint: "Project slugs or globs, comma-separated; none listed matches nothing.",
            mono: true,
          }),
      ),
      h.div.class("flex min-w-0 flex-col gap-3").children(
        AnyToggle(h, view, "environments", "Any environment"),
        isSet(view, "environments") &&
          TextField(h, view, {
            field: "environments",
            id: "sentry-environments",
            label: "Environments",
            placeholder: "ci, ci-v2",
            hint: "Comma-separated; none listed matches nothing.",
            mono: true,
          }),
      ),
      TextField(h, view, {
        field: "minEvents",
        id: "sentry-min-events",
        label: "Minimum events",
        placeholder: "1",
        numeric: true,
      }),
      h.div.class("flex items-end sm:pb-2").children(
        Checkbox(h, {
          id: "sentry-unhandled-only",
          label: "Unhandled errors only",
          checked: model.rows.unhandledOnly,
          onChange: (selected) => AutomationFormMessage.ToggledUnhandledOnly({ selected }),
        }),
      ),
      h.div
        .class("flex flex-col gap-2.5 sm:col-span-2")
        .attr("role", "group")
        .attr("aria-labelledby", "sentry-tags-label")
        .children(
          ClusterLabel(h, "sentry-tags-label", "Tags"),
          h.p
            .class("-mt-1 text-[13px] text-pretty text-muted-foreground")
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
    ),
  );
};

export const TriggerFields = (h: H, view: FormView) => {
  const { values } = view.model.form;
  return Section(
    h,
    {
      id: "automation-trigger",
      title: "Trigger",
      description:
        "What starts a run. Either way, each request lands on the automation's webhook URL.",
    },
    h.div
      .class("grid gap-3 sm:grid-cols-2")
      .attr("role", "radiogroup")
      .attr("aria-label", "Trigger kind")
      .children(
        KindChoice(h, view, {
          kind: "http",
          label: "HTTP (any JSON body)",
          detail: "Any JSON posted to the webhook URL queues a run with it as the event.",
        }),
        KindChoice(h, view, {
          kind: "sentry",
          label: "Sentry issue webhooks",
          detail:
            "Signed issue webhooks from a Sentry integration, kept when they pass the filters.",
        }),
      ),
    values.trigger === "sentry"
      ? h.div.class("flex flex-col gap-5").children(
          h.div.class("grid gap-5 sm:grid-cols-2").children(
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
          ),
          TextField(h, view, {
            field: "baseUrl",
            id: "sentry-base-url",
            label: "Sentry URL",
            placeholder: DEFAULT_SENTRY_BASE_URL,
            mono: true,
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
