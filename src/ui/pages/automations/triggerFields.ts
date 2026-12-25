/**
 * The trigger: its kind, then only that kind's fields. HTTP has an optional
 * token; Sentry its secrets, the issue events and, once asked for, the filters
 * (a blank one matches everything); a schedule a rhythm or a cron expression.
 */
import { Option, Schema } from "effect";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { describedBy, errorOf } from "@/lib/fields";
import { BoltIcon, ClockIcon, WebhookIcon } from "@/lib/icons";
import {
  DEFAULT_SENTRY_BASE_URL,
  type SentryIssueEvent,
  SentryLevel,
} from "../../../domain/Trigger.ts";
import { levelsOf, Rhythm, type SentryListFilter, type SlotField } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import {
  CheckboxField,
  Cluster,
  FieldHint,
  Folded,
  type H,
  KeyValueRows,
  pairClass,
  Section,
  type Segment,
  Segmented,
  stackClass,
  TextField,
} from "./formFields.ts";
import { SecretField } from "./secretFields.ts";

const TRIGGER_KINDS: ReadonlyArray<Segment> = [
  { value: "http", label: "HTTP", icon: WebhookIcon },
  { value: "sentry", label: "Sentry", icon: BoltIcon },
  { value: "schedule", label: "Schedule", icon: ClockIcon },
];

const ISSUE_EVENTS: ReadonlyArray<{ readonly event: SentryIssueEvent; readonly label: string }> = [
  { event: "created", label: "New issues" },
  { event: "regression", label: "Regressions" },
];

/** Under a filter stored as an empty list: it matches nothing, which blank text alone would not say. */
const MatchesNothing = (h: H, view: FormView, filter: SentryListFilter, any: string) =>
  view.model.rows.setFilters.includes(filter) &&
  h.div.class("flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-warning").children(
    h.span.children("Set to an empty list, so no issue matches."),
    Button(h, {
      variant: "outline",
      size: "sm",
      props: { type: "button" },
      onPress: AutomationFormMessage.ClickedClearFilter({ filter }),
    }).children(any),
  );

const SentryFilterFields = (h: H, view: FormView) => {
  const { values } = view.model.form;
  const { rows } = view.model;
  const levels = levelsOf(rows);
  return h.div.class(stackClass).children(
    h.div.class(pairClass).children(
      h.div.class("flex min-w-0 flex-col gap-2").children(
        TextField(h, view, {
          field: "projects",
          id: "sentry-projects",
          label: "Projects",
          placeholder: "Any project",
          hint: "Slugs or patterns such as pat-*, separated by commas.",
          mono: true,
        }),
        values.projects.trim() === "" && MatchesNothing(h, view, "projects", "Match any project"),
      ),
      h.div.class("flex min-w-0 flex-col gap-2").children(
        TextField(h, view, {
          field: "environments",
          id: "sentry-environments",
          label: "Environments",
          placeholder: "Any environment",
          hint: "Separated by commas.",
          mono: true,
        }),
        values.environments.trim() === "" &&
          MatchesNothing(h, view, "environments", "Match any environment"),
      ),
    ),
    Cluster(
      h,
      "Levels",
      h.div.class("flex flex-wrap gap-x-5 gap-y-2.5").children(
        SentryLevel.literals.map((level) =>
          CheckboxField(h, {
            id: `sentry-level-${level}`,
            label: level,
            checked: levels.includes(level),
            onChange: (selected) => AutomationFormMessage.ToggledLevel({ level, selected }),
          }).key(level),
        ),
      ),
      levels.length === 0 &&
        h.p.class("text-sm text-warning").children("No level is checked, so no issue matches."),
    ),
    h.div.class(pairClass).children(
      TextField(h, view, {
        field: "minEvents",
        id: "sentry-min-events",
        label: "Minimum events",
        placeholder: "1",
        numeric: true,
      }),
      h.div.class("flex items-end sm:pb-1.5").children(
        CheckboxField(h, {
          id: "sentry-unhandled-only",
          label: "Unhandled errors only",
          checked: rows.unhandledOnly,
          onChange: (selected) => AutomationFormMessage.ToggledUnhandledOnly({ selected }),
        }),
      ),
    ),
    Cluster(
      h,
      "Tags",
      h.p
        .class("text-sm text-pretty text-muted-foreground")
        .children("An issue needs one of the values of every tag listed, separated by commas."),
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

const SentryFields = (h: H, view: FormView) =>
  h.div
    .key("sentry")
    .class(stackClass)
    .children(
      h.p
        .key("connect")
        .class("text-sm text-pretty text-muted-foreground")
        .children(
          "Both secrets come from an Internal Integration in Sentry.",
          view.automation === null &&
            " Give the integration this automation's webhook URL after you create the automation.",
        ),
      h.div
        .key("secrets")
        .class(pairClass)
        .children(
          SecretField(h, view, {
            field: "clientSecret",
            id: "sentry-client-secret",
            label: "Client secret",
            none: "Choose a secret",
            required: true,
            hint: "Checks that a webhook came from Sentry.",
          }),
          SecretField(h, view, {
            field: "authToken",
            id: "sentry-auth-token",
            label: "API token",
            none: "Choose a secret",
            required: true,
            hint: "Reads the issue (Issue & Event: read).",
          }),
        ),
      h.div
        .key("source")
        .class(pairClass)
        .children(
          TextField(h, view, {
            field: "baseUrl",
            id: "sentry-base-url",
            label: "Sentry URL",
            placeholder: DEFAULT_SENTRY_BASE_URL,
            mono: true,
          }),
          Cluster(
            h,
            "Start on",
            h.div.class("flex min-h-8 flex-wrap items-center gap-x-5 gap-y-2").children(
              ISSUE_EVENTS.map(({ event, label }) =>
                CheckboxField(h, {
                  id: `sentry-on-${event}`,
                  label,
                  checked: view.model.rows.on.includes(event),
                  onChange: (selected) => AutomationFormMessage.ToggledOn({ event, selected }),
                }).key(event),
              ),
            ),
            view.model.rows.on.length === 0 &&
              h.p
                .class("text-sm text-warning")
                .children("Neither is checked, so no issue starts a run."),
          ),
        ),
      view.model.shown.includes("filters")
        ? SentryFilterFields(h, view).key("filters")
        : Folded(h, {
            summary: "Issues of any project, environment and level.",
            part: "filters",
            action: "Add filters",
            label: "Add filters",
          }).key("filters"),
    );

const RHYTHMS: ReadonlyArray<Segment & { readonly value: Rhythm }> = [
  { value: "hour", label: "Hourly" },
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "custom", label: "Cron" },
];

const decodeRhythm = Schema.decodeUnknownOption(Rhythm);

/** By cron's weekday number. */
export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const SlotSelect = (
  h: H,
  view: FormView,
  options: {
    readonly field: SlotField;
    readonly label: string;
    readonly choices: ReadonlyArray<string>;
  },
) => {
  const id = `schedule-${options.field}`;
  const value = view.model.rows.slot[options.field];
  return Field(h, { class: "min-w-0" }).children(
    FieldLabel(h).attr("for", id).children(options.label),
    NativeSelect(h, {
      value,
      onChange: ({ value }) => AutomationFormMessage.UpdatedSlot({ field: options.field, value }),
    })
      .attr("id", id)
      .children(
        options.choices.map((label, index) =>
          NativeSelectOption(h)
            .key(String(index))
            .attr("value", String(index))
            .selected(String(index) === value)
            .children(label),
        ),
      ),
  );
};

const MINUTES = Array.from({ length: 60 }, (_, minute) => `:${String(minute).padStart(2, "0")}`);

/** The time of a daily or weekly schedule; it carries the cron field's problem, a blank time. */
const TimeField = (h: H, view: FormView) => {
  const id = "schedule-time";
  const error = errorOf(view.fields.cron) === null ? null : "Choose a time";
  return Field(h, { class: "min-w-0" })
    .attr("data-invalid", error === null ? undefined : "true")
    .children(
      FieldLabel(h).attr("for", id).children("Time"),
      Input(h, {
        props: { value: view.model.rows.slot.time },
        onUpdate: ({ value }) => AutomationFormMessage.UpdatedSlot({ field: "time", value }),
        class: "tabular-nums",
      }).attrs({ id, type: "time", ...describedBy(id, error) }),
      FieldHint(h, id, error, undefined),
    );
};

const ScheduleFields = (h: H, view: FormView) => {
  const { rhythm } = view.model.rows;
  return h.div
    .key("schedule")
    .class(stackClass)
    .children(
      Segmented(h, {
        key: "rhythm",
        label: "How often",
        value: rhythm,
        segments: RHYTHMS,
        onPick: (value) =>
          Option.match(decodeRhythm(value), {
            onNone: () => undefined,
            onSome: (rhythm) => AutomationFormMessage.PickedRhythm({ rhythm }),
          }),
      }),
      h.div
        .key("slot")
        .class(pairClass)
        .children(
          rhythm === "week" &&
            SlotSelect(h, view, { field: "day", label: "Day", choices: WEEKDAYS }).key("day"),
          rhythm === "custom"
            ? TextField(h, view, {
                field: "cron",
                id: "schedule-cron",
                label: "Cron expression",
                placeholder: "0 3 * * *",
                hint: "Minute, hour, day, month, weekday; seconds may come first.",
                mono: true,
                required: true,
              }).key("cron")
            : rhythm === "hour"
              ? SlotSelect(h, view, {
                  field: "minute",
                  label: "Minutes past the hour",
                  choices: MINUTES,
                }).key("minute")
              : TimeField(h, view).key("time"),
          TextField(h, view, {
            field: "timezone",
            id: "schedule-timezone",
            label: "Timezone",
            placeholder: "UTC",
            hint: "An IANA name, such as Europe/Berlin.",
            mono: true,
          }).key("timezone"),
        ),
    );
};

export const TriggerFields = (h: H, view: FormView) => {
  const { trigger } = view.model.form.values;
  return Section(
    h,
    { id: "automation-trigger", title: "Trigger", description: "What starts a run." },
    Segmented(h, {
      key: "trigger",
      label: "Trigger kind",
      value: trigger,
      segments: TRIGGER_KINDS,
      onPick: (value) => AutomationFormMessage.UpdatedField({ field: "trigger", value }),
    }),
    trigger === "sentry"
      ? SentryFields(h, view)
      : trigger === "schedule"
        ? ScheduleFields(h, view)
        : SecretField(h, view, {
            field: "tokenSecret",
            id: "http-token-secret",
            label: "Token secret",
            none: "None: anyone with the URL can start a run",
            hint: "When set, a request needs ?token= or the X-Auto-Token header with its value.",
          }).key("token"),
  );
};
