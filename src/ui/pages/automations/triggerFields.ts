/**
 * The trigger: `http` (with an optional token secret) or Sentry (its client
 * secret, API token, base URL and every filter). A list filter is "any"
 * until it is set; a set one matches only what it lists.
 */
import { DateTime, Result } from "effect";
import { RadioGroupItem, RadioGroupPrimitive, RadioGroupRoot } from "@/components/ui/radio-group";
import { formatTimestampIn } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DEFAULT_SCHEDULE_TIMEZONE } from "../../../domain/Schedule.ts";
import {
  DEFAULT_SENTRY_BASE_URL,
  type SentryIssueEvent,
  SentryLevel,
} from "../../../domain/Trigger.ts";
import { schedulePreview, type SentryListFilter } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import {
  CheckboxField,
  Cluster,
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

type TriggerKind = "http" | "sentry" | "schedule";

const TRIGGER_KINDS: ReadonlyArray<{
  readonly kind: TriggerKind;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    kind: "http",
    label: "HTTP (any JSON body)",
    detail: "Any JSON posted to the webhook URL queues a run with it as the event.",
  },
  {
    kind: "sentry",
    label: "Sentry issue webhooks",
    detail: "Signed issue webhooks from a Sentry integration, kept when they pass the filters.",
  },
  {
    kind: "schedule",
    label: "Schedule (cron)",
    detail: "Runs on a cron schedule, e.g. daily at 03:00, in UTC or an IANA timezone.",
  },
];

/**
 * The trigger kind: one bordered tile per kind, the selected one with a white
 * border. Each tile is the radio's `<label>`, so a click anywhere on it picks
 * the radio, and nothing is drawn over the radio itself. The title alone names
 * the radio; the line under it describes it.
 */
const TriggerKindChoice = (h: H, view: FormView) => {
  const selected = view.model.form.values.trigger;
  return RadioGroupPrimitive(h, {
    props: { value: selected, items: TRIGGER_KINDS.map(({ kind }) => ({ value: kind })) },
    onEmit: {
      Picked: ({ value }) => AutomationFormMessage.UpdatedField({ field: "trigger", value }),
    },
    view: (radioGroup) =>
      RadioGroupRoot(h, radioGroup, { class: "gap-3 sm:grid-cols-2" })
        .attr("aria-label", "Trigger kind")
        .children(
          TRIGGER_KINDS.map(({ kind, label, detail }) => {
            const id = `trigger-${kind}`;
            return h.label
              .key(kind)
              .attr("for", id)
              .class(
                cn(
                  "flex cursor-pointer items-start gap-3 rounded-md border bg-background px-4 py-3.5 transition-colors duration-150 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                  selected === kind
                    ? "border-foreground"
                    : "border-border-strong hover:border-white/25",
                ),
              )
              .children(
                RadioGroupItem(h, radioGroup, { value: kind, class: "mt-0.5" }).attrs({
                  id,
                  "aria-labelledby": `${id}-label`,
                  "aria-describedby": `${id}-description`,
                }),
                h.span
                  .class("flex min-w-0 flex-col gap-1")
                  .children(
                    h.span
                      .id(`${id}-label`)
                      .class("text-sm leading-snug font-medium text-foreground")
                      .children(label),
                    h.span
                      .id(`${id}-description`)
                      .class("text-[13px] text-pretty text-muted-foreground")
                      .children(detail),
                  ),
              );
          }),
        ),
  });
};

/** "Any …" for a list filter: unchecking it sets the filter, to what is listed below it. */
const AnyToggle = (h: H, view: FormView, filter: SentryListFilter, label: string) =>
  CheckboxField(h, {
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
      Cluster(
        h,
        "Issue webhooks",
        ...ISSUE_EVENTS.map(({ event, label }) =>
          CheckboxField(h, {
            id: `sentry-on-${event}`,
            label,
            checked: model.rows.on.includes(event),
            onChange: (selected) => AutomationFormMessage.ToggledOn({ event, selected }),
          }).key(event),
        ),
      ),
      Cluster(
        h,
        "Levels",
        AnyToggle(h, view, "levels", "Any level"),
        isSet(view, "levels") &&
          h.div.class("flex flex-wrap gap-x-4 gap-y-2.5 pl-6.5").children(
            SentryLevel.literals.map((level) =>
              CheckboxField(h, {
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
        CheckboxField(h, {
          id: "sentry-unhandled-only",
          label: "Unhandled errors only",
          checked: model.rows.unhandledOnly,
          onChange: (selected) => AutomationFormMessage.ToggledUnhandledOnly({ selected }),
        }),
      ),
      h.div.class("sm:col-span-2").children(
        Cluster(
          h,
          "Tags",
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
    ),
  );
};

const ScheduleFields = (h: H, view: FormView) => {
  const { values } = view.model.form;
  const zone = values.timezone.trim() === "" ? DEFAULT_SCHEDULE_TIMEZONE : values.timezone.trim();
  const preview =
    values.cron.trim() === "" ? null : schedulePreview(values, DateTime.nowUnsafe(), 3);
  return h.div.class("flex flex-col gap-5").children(
    h.div.class("grid gap-5 sm:grid-cols-2").children(
      TextField(h, view, {
        field: "cron",
        id: "schedule-cron",
        label: "Cron expression",
        placeholder: "0 3 * * *",
        hint: "5-field cron (minute hour day month weekday), e.g. 0 3 * * *; seconds are optional.",
        mono: true,
        required: true,
      }),
      TextField(h, view, {
        field: "timezone",
        id: "schedule-timezone",
        label: "Timezone",
        placeholder: "UTC",
        hint: "Optional IANA timezone, e.g. Europe/Berlin; default UTC.",
        mono: true,
      }),
    ),
    h.div.class("flex flex-col gap-2").children(
      h.p.class("text-[13px] font-medium text-foreground").children("Next runs"),
      preview === null
        ? h.p
            .class("text-[13px] text-muted-foreground")
            .attr("data-slot", "schedule-preview-hint")
            .children("Enter a cron expression to see the next runs.")
        : Result.match(preview, {
            onFailure: (message) =>
              h.p
                .class("text-[13px] text-destructive")
                .attr("data-slot", "schedule-preview-error")
                .children(message),
            onSuccess: (fires) =>
              h.ul
                .class("flex flex-col gap-1 font-mono text-[13px] text-muted-foreground")
                .attr("aria-label", "Next runs")
                .attr("data-slot", "schedule-next-fires")
                .children(
                  fires.map((iso) =>
                    h.li.key(iso).class("tabular-nums").children(formatTimestampIn(iso, zone)),
                  ),
                ),
          }),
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
      description: "What starts a run: a hook request, Sentry issue webhooks, or a cron schedule.",
    },
    TriggerKindChoice(h, view),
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
      : values.trigger === "schedule"
        ? ScheduleFields(h, view)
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
