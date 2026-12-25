/**
 * Beside the form, what it makes as it stands: in words with the next runs, an
 * example event or a curl; as the `automation.json` the CLI applies; and the
 * command that applies it. Under it, what is still missing and the submit.
 */
import { DateTime, Option, Result, Schema } from "effect";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import { Tabs, TabsContent, TabsList, TabsRoot, TabsTrigger } from "@/components/ui/tabs";
import { formatFire, formatUntil } from "@/lib/format";
import { DEFAULT_AUTO_DIR } from "../../../domain/Automation.ts";
import { DEFAULT_SCHEDULE_TIMEZONE } from "../../../domain/Schedule.ts";
import type { SentryEvent } from "../../../domain/Trigger.ts";
import {
  type AutomationFormValues,
  type FormRows,
  levelsOf,
  missingOf,
  schedulePreview,
  specOf,
  splitList,
} from "./automationFormState.ts";
import { AutomationFormMessage, type FormView, PreviewTab } from "./AutomationFormModel.ts";
import { curlExample, hookUrlOf } from "./automationsCommands.ts";
import type { H } from "./formFields.ts";
import { WEEKDAYS } from "./triggerFields.ts";

const TABS: ReadonlyArray<{ readonly value: PreviewTab; readonly label: string }> = [
  { value: "does", label: "What it does" },
  { value: "spec", label: "automation.json" },
  { value: "cli", label: "CLI" },
];

const decodeTab = Schema.decodeUnknownOption(PreviewTab);

const orList = (items: ReadonlyArray<string>): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;

const andList = (items: ReadonlyArray<string>): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;

const zoneOf = (values: AutomationFormValues): string =>
  values.timezone.trim() === "" ? DEFAULT_SCHEDULE_TIMEZONE : values.timezone.trim();

const sentryIssues = (values: AutomationFormValues, rows: FormRows): string => {
  const created = rows.on.includes("created");
  const regression = rows.on.includes("regression");
  const levels = levelsOf(rows);
  const conditions = [
    ...(rows.setFilters.includes("projects")
      ? [`in ${orList(splitList(values.projects)) || "no project"}`]
      : []),
    ...(rows.setFilters.includes("environments")
      ? [`from ${orList(splitList(values.environments)) || "no environment"}`]
      : []),
    ...(rows.setFilters.includes("levels") ? [`at level ${orList(levels) || "none"}`] : []),
    ...rows.tags.flatMap(({ key, value }) =>
      key.trim() === "" ? [] : [`tagged ${key.trim()}: ${orList(splitList(value)) || "nothing"}`],
    ),
    ...(values.minEvents.trim() === "" ? [] : [`seen at least ${values.minEvents.trim()} times`]),
  ];
  const kind =
    created && regression ? "new or returning" : created ? "new" : regression ? "returning" : null;
  if (kind === null) return "No Sentry issue";
  const issue = `A ${kind}${rows.unhandledOnly ? ", unhandled" : ""} Sentry issue`;
  return [issue, ...conditions].join(", ");
};

/** What starts a run, as the start of a sentence. */
export const triggerInWords = (values: AutomationFormValues, rows: FormRows): string => {
  switch (values.trigger) {
    case "sentry":
      return sentryIssues(values, rows);
    case "schedule": {
      const { minute, time, day } = rows.slot;
      const when = {
        hour: `Every hour at :${minute.padStart(2, "0")}`,
        day: `Every day at ${time || "…"}`,
        week: `Every ${WEEKDAYS[Number(day)] ?? "week"} at ${time || "…"}`,
        custom: `The cron schedule ${values.cron.trim() || "…"}`,
      }[rows.rhythm];
      return `${when}, ${zoneOf(values)}`;
    }
    default:
      return values.tokenSecret === ""
        ? "Any request to its URL"
        : `A request to its URL with the token in ${values.tokenSecret}`;
  }
};

const EXAMPLE_ISSUE = JSON.stringify(
  {
    source: "sentry",
    issueId: "790441",
    shortId: "WEB-1426",
    project: "web",
    url: "https://sentry.io/issues/790441/",
    environment: "production",
    release: "web@2.4.0",
    tags: { branch: "main" },
    title: "TypeError: Cannot read properties of undefined",
    culprit: "checkout.submit",
    level: "error",
  } satisfies SentryEvent,
  null,
  2,
);

/** The webhook URL of an automation that has no id yet. */
const futureHookUrl = (): string => {
  const base = typeof document === "undefined" ? "/hooks/" : new URL("/hooks/", document.baseURI);
  return `${String(base)}aut_…`;
};

const partTitleClass = "text-sm font-semibold text-foreground";

const Code = (h: H, label: string, text: string) =>
  CodeBlock(h, { size: "sm" })
    .attr("role", "group")
    .attr("aria-label", label)
    .children(
      CodeBlockActions(h).children(
        CodeBlockCopyButton(h, { key: `copy-${label}`, props: { value: text } }),
      ),
      CodeBlockContent(h, {
        text,
        wrap: true,
        class: "text-[13px] leading-5 [overflow-wrap:anywhere]",
      }),
    );

const NextRuns = (h: H, values: AutomationFormValues) => {
  const now = DateTime.nowUnsafe();
  return h.div.class("flex flex-col gap-2").children(
    h.h3.class(partTitleClass).children("Next runs"),
    values.cron.trim() === ""
      ? h.p.class("text-sm text-muted-foreground").children("Choose when it runs to see them.")
      : Result.match(schedulePreview(values, now, 3), {
          onFailure: (message) =>
            h.p
              .class("text-sm text-destructive")
              .attr("data-slot", "schedule-preview-error")
              .children(message),
          onSuccess: (fires) =>
            h.ul
              .class("flex flex-col gap-1.5 text-sm tabular-nums")
              .attr("aria-label", "Next runs")
              .children(
                fires.map((iso) =>
                  h.li
                    .key(iso)
                    .class("flex justify-between gap-4")
                    .children(
                      formatFire(iso, zoneOf(values)),
                      h.span
                        .class("text-muted-foreground")
                        .children(formatUntil(iso, DateTime.toEpochMillis(now))),
                    ),
                ),
              ),
        }),
  );
};

const codeClass = "font-mono text-[0.9375rem] [overflow-wrap:anywhere]";

const InWords = (h: H, view: FormView) => {
  const { values } = view.model.form;
  const { rows } = view.model;
  const secrets = rows.bindings.map(({ secret }) => secret);
  return h.div.class("flex flex-col gap-5").children(
    h.p
      .class("text-base leading-relaxed text-pretty text-muted-foreground")
      .attr("data-slot", "automation-in-words")
      .children(
        h.strong
          .class("font-semibold [overflow-wrap:anywhere] text-foreground")
          .children(triggerInWords(values, rows)),
        " runs ",
        h.code
          .class(codeClass, "text-foreground")
          .children(values.autoDir.trim() || DEFAULT_AUTO_DIR),
        " from ",
        values.repo.trim() === ""
          ? "your repository"
          : h.code.class(codeClass, "text-foreground").children(values.repo.trim()),
        secrets.length > 0 && `, with ${andList(secrets)}`,
        ".",
        !rows.enabled && " It is disabled, so nothing runs yet.",
      ),
    values.trigger === "schedule"
      ? NextRuns(h, values)
      : h.div
          .class("flex flex-col gap-2")
          .children(
            h.h3
              .class(partTitleClass)
              .children(
                values.trigger === "sentry" ? "What the workflow receives" : "How to start it",
              ),
            values.trigger === "sentry"
              ? Code(h, "example event", EXAMPLE_ISSUE)
              : Code(
                  h,
                  "curl example",
                  curlExample(
                    view.automation === null ? futureHookUrl() : hookUrlOf(view.automation.id),
                    values.tokenSecret === "" ? undefined : values.tokenSecret,
                  ),
                ),
          ),
  );
};

const Cli = (h: H, values: AutomationFormValues) =>
  h.div
    .class("flex flex-col gap-3")
    .children(
      h.p
        .class("text-sm text-pretty text-muted-foreground")
        .children(
          "Keep automation.json in the repository and apply it from a terminal or CI. It updates the automation with this name, and applying it again changes nothing.",
        ),
      Code(
        h,
        "apply command",
        `auto automations apply -f ${values.autoDir.trim() || DEFAULT_AUTO_DIR}/automation.json`,
      ),
    );

export const FormPreview = (h: H, view: FormView, saving: boolean) => {
  const { form, preview, rows, submitError } = view.model;
  const missing = missingOf(form.values);
  const editing = view.automation !== null;
  return h.aside
    .attr("aria-label", "Preview")
    .class(
      "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card xl:sticky xl:top-20 xl:max-h-[calc(100dvh-12.5rem)]",
    )
    .children(
      Tabs(h, {
        key: "preview",
        props: { value: preview, tabs: TABS.map(({ value }) => ({ value })) },
        onEmit: {
          Selected: ({ value }) =>
            Option.match(decodeTab(value), {
              onNone: () => undefined,
              onSome: (tab) => AutomationFormMessage.SelectedPreview({ tab }),
            }),
        },
        view: (tabs) =>
          TabsRoot(h, tabs, { class: "min-h-0 flex-1 gap-0" }).children(
            TabsList(h, tabs, {
              variant: "line",
              class:
                "w-full shrink-0 justify-start gap-1 border-b border-border px-3 py-0 group-data-horizontal/tabs:h-11",
            })
              .attr("aria-label", "Preview as")
              .children(
                TABS.map(({ value, label }) =>
                  TabsTrigger(h, tabs, {
                    value,
                    class:
                      "h-full flex-none rounded-none border-0 border-b-2 px-2 data-active:border-foreground data-active:text-foreground dark:data-active:text-foreground",
                  })
                    .key(value)
                    .children(label),
                ),
              ),
            TABS.map(({ value }) =>
              TabsContent(h, tabs, { value, class: "min-h-0 overflow-y-auto p-5" })
                ?.key(value)
                .children(
                  value === "does"
                    ? InWords(h, view)
                    : value === "spec"
                      ? Code(h, "automation.json", specOf(form.values, rows))
                      : Cli(h, form.values),
                ),
            ),
          ),
      }),
      h.div.class("flex shrink-0 flex-col gap-3 border-t border-border px-5 py-4").children(
        submitError !== null && ErrorAlert(h).children(submitError),
        h.div.class("flex flex-wrap items-center justify-between gap-x-4 gap-y-3").children(
          h.p
            .class("min-w-0 flex-1 basis-32 text-sm text-pretty text-muted-foreground")
            .attr("data-slot", "form-status")
            .children(
              missing.length > 0
                ? `Still needs ${andList(missing)}.`
                : editing
                  ? "The webhook URL stays the same."
                  : "Ready to create.",
            ),
          Button(h, { props: { type: "submit", disabled: saving } })
            .class("max-sm:w-full")
            .children(saving ? "Saving…" : editing ? "Save automation" : "Create automation"),
        ),
      ),
    );
};
