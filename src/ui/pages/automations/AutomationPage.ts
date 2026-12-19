/**
 * One automation: its health (the last run, the strip of its recent runs and
 * the newest runs), its webhook with a curl example (or, for Sentry, its
 * filters), and its configuration, environment and secrets. Run now, Edit
 * and a menu (copy the webhook URL, deliveries, delete) sit in the header.
 */
import { DateTime, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Loading, PageHeader } from "@/components/layout";
import { RunStrip, RunsTable } from "@/components/runs";
import { RunStatusLabel } from "@/components/status";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader } from "@/components/ui/card";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ToastProvider } from "@/components/ui/sonner";
import { formatShortTime, formatTimestamp, formatTimestampIn } from "@/lib/format";
import { Icon } from "@/lib/icon";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CopyIcon,
  InfoIcon,
  PencilIcon,
  PlayIcon,
  TerminalIcon,
  WorkflowIcon,
} from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import { cn } from "@/lib/utils";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import { type Automation, bindingEnv } from "../../../domain/Automation.ts";
import { HookResponse } from "../../../domain/Delivery.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import type { NotificationRule } from "../../../domain/Notification.ts";
import type { Run } from "../../../domain/Run.ts";
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  parseSchedule,
  scheduleFires,
} from "../../../domain/Schedule.ts";
import {
  DEFAULT_SENTRY_BASE_URL,
  type SentryTrigger,
  TOKEN_HEADER,
} from "../../../domain/Trigger.ts";
import { GetAutomation } from "../../automations/GetAutomation.ts";
import { AppRoute } from "../../routes.ts";
import { ListRuns } from "../../runs/ListRuns.ts";
import {
  automationActionResultCases,
  CopyHookUrl,
  copiedHookUrlToast,
  DeleteAutomation,
  deletedToast,
  hookUrlOf,
  queuedRunToast,
} from "./automationsCommands.ts";
import {
  AutomationActionsMenu,
  DeleteAutomationDialog,
  DisabledBadge,
  RunNowSheet,
  TriggerBadge,
} from "./automationViews.ts";

const AppNavigation = Router.navigable(AppRoute);

/** How many bars the strip shows, and how many runs the table lists. */
export const AUTOMATION_STRIP_LENGTH = 30;
export const AUTOMATION_RUNS_SHOWN = 20;

export const AutomationMessage = UiSchema.TaggedEnum({
  ...automationActionResultCases,
  ClickedRunNow: {},
  RequestedCloseRunNow: {},
  QueuedRunNow: { response: HookResponse },
  RequestedOpenMenu: {},
  RequestedCloseMenu: {},
  ClickedCopyHookUrl: {},
  PickedDelete: { name: Schema.String },
  ClickedKeepAutomation: {},
  ConfirmedDeleteAutomation: { id: AutomationId, name: Schema.String },
});
export type AutomationMessage = typeof AutomationMessage.Type;

export const AutomationModel = Schema.Struct({
  menuOpen: Schema.Boolean,
  runNowOpen: Schema.Boolean,
  /** The name Delete waits on a confirmation for. */
  confirmingDelete: Schema.NullOr(Schema.String),
  deleteError: Schema.NullOr(Schema.String),
});
export type AutomationModel = typeof AutomationModel.Type;

type H = Html.H<AutomationMessage>;

/** The curl that fires an HTTP trigger; a token goes in the query, as a placeholder. */
export const curlExample = (url: string, tokenSecret: string | undefined): string =>
  tokenSecret === undefined
    ? `curl -X POST ${url} -H 'content-type: application/json' -d '{}'`
    : `curl -X POST '${url}?token=…' -H 'content-type: application/json' -d '{}'`;

/** A label/value row of a spec sheet; mono for machine values. */
const SpecRow = <V extends View.Children<AutomationMessage>[number]>(
  h: H,
  label: string,
  value: V,
  options: { readonly mono?: boolean } = {},
) =>
  h.div
    .class("grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-3 py-2")
    .children(
      h.dt.class("text-[13px] text-muted-foreground").children(label),
      h.dd
        .class(
          cn(
            "min-w-0 text-[13px] [overflow-wrap:anywhere] text-foreground",
            options.mono !== false && "font-mono tabular-nums",
          ),
        )
        .children(value),
    );

const specListClass = "flex flex-col divide-y divide-border";

const inlineLinkClass =
  "underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const Header = (h: H, model: AutomationModel, automation: Automation, last: Run | undefined) =>
  h.div.class("flex flex-col").children(
    PageHeader(h, {
      title: automation.name,
      actions: [
        Button(h, {
          props: { type: "button" },
          onPress: AutomationMessage.ClickedRunNow(),
        })
          .attrs({
            "aria-label": `Run now: ${automation.name}`,
            "aria-haspopup": "dialog",
            "aria-expanded": model.runNowOpen ? "true" : "false",
          })
          .children(Icon(h, PlayIcon, { class: "size-3.5" }), h.span.children("Run now")),
        h.a
          .class(buttonVariants({ variant: "outline" }))
          .attrs({
            href: AppRoute.EditAutomation.href({ params: { id: automation.id } }),
            "aria-label": `Edit ${automation.name}`,
          })
          .children(Icon(h, PencilIcon, { class: "size-3.5" }), "Edit"),
        AutomationActionsMenu(h, {
          automation,
          open: model.menuOpen,
          edit: false,
          triggerVariant: "outline",
          messages: {
            open: AutomationMessage.RequestedOpenMenu(),
            close: AutomationMessage.RequestedCloseMenu(),
            copyHookUrl: AutomationMessage.ClickedCopyHookUrl(),
            delete: AutomationMessage.PickedDelete({ name: automation.name }),
          },
        }),
      ],
    }),
    h.div
      .class("-mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 pb-6")
      .attr("aria-label", "Status")
      .attr("role", "group")
      .children(
        last === undefined
          ? h.span
              .class("inline-flex h-6 items-center gap-1.5 text-[13px] text-faint")
              .children(
                h.span.attr("aria-hidden", "true").class("size-2 rounded-full border border-faint"),
                "No runs yet",
              )
          : h.span
              .class("inline-flex items-center gap-2")
              .children(
                RunStatusLabel(h, last.status),
                h.span
                  .class("font-mono text-xs text-faint tabular-nums")
                  .attr("title", formatTimestamp(last.queuedAt))
                  .children(formatShortTime(last.queuedAt)),
              ),
        h.span.class("h-4 w-px bg-border-strong").attr("aria-hidden", "true"),
        TriggerBadge(h, automation),
        !automation.enabled && DisabledBadge(h),
      ),
  );

const RecentRuns = (
  h: H,
  automation: Automation,
  runs: AsyncResult.AsyncResult<ReadonlyArray<Run>, AutoClientError>,
) => {
  const loaded = AsyncResult.value(runs);
  const error = failureMessage(runs);
  const list = Option.getOrElse(loaded, () => []);
  return Card(h, { class: "gap-0 py-0" })
    .attr("aria-labelledby", "recent-runs-title")
    .children(
      CardHeader(h, { class: "items-center border-b border-border py-3" }).children(
        h.h2
          .id("recent-runs-title")
          .class("text-sm font-semibold tracking-[-0.01em]")
          .children("Recent runs"),
        CardAction(h, { class: "self-center" }).children(
          h.a
            .class(cn(buttonVariants({ variant: "ghost", size: "sm" }), "-mr-1.5"))
            .attr("href", AppRoute.Runs.href({ search: { automation: automation.id } }))
            .children("View all runs", Icon(h, ArrowRightIcon, { class: "size-3.5" })),
        ),
      ),
      error !== null && h.div.class("p-4").children(ErrorAlert(h).children(error)),
      Option.isNone(loaded)
        ? error === null &&
            h.div
              .class("flex flex-col gap-3 p-4")
              .attr("aria-busy", "true")
              .children(
                h.p.class("sr-only").children("Loading runs…"),
                Skeleton(h, { class: "h-5 w-full max-w-md" }),
                Skeleton(h, { class: "h-4 w-full" }),
                Skeleton(h, { class: "h-4 w-full" }),
                Skeleton(h, { class: "h-4 w-2/3" }),
              )
        : list.length === 0
          ? Empty(h, { class: "py-10" }).children(
              EmptyHeader(h).children(
                EmptyMedia(h, { variant: "icon" }).children(Icon(h, ActivityIcon)),
                EmptyTitle(h).children("No runs yet"),
                EmptyDescription(h).children(
                  "Fire the webhook, or queue one by hand to see the workflow's logs.",
                ),
              ),
              EmptyContent(h).children(
                Button(h, {
                  variant: "outline",
                  props: { type: "button" },
                  onPress: AutomationMessage.ClickedRunNow(),
                }).children(Icon(h, PlayIcon, { class: "size-3" }), "Queue a run"),
              ),
            )
          : h.div.class("flex flex-col").children(
              h.div
                .class("flex flex-wrap items-center justify-between gap-3 px-4 py-3")
                .children(
                  RunStrip(h, list, { length: AUTOMATION_STRIP_LENGTH }),
                  h.span
                    .class("font-mono text-xs text-faint tabular-nums")
                    .children("oldest → newest"),
                ),
              h.div.class("border-t border-border").children(
                RunsTable(h, list.slice(0, AUTOMATION_RUNS_SHOWN), {
                  label: `Recent runs of ${automation.name}`,
                }),
              ),
            ),
    );
};

const listOrAny = (values: ReadonlyArray<string> | undefined): string =>
  values === undefined || values.length === 0 ? "any" : values.join(", ");

const notifySummary = (rule: NotificationRule | null): string => {
  if (rule === null) return "off";
  if (rule.on.length === 0) return `${rule.secret} (no outcomes selected)`;
  return `${rule.secret} on ${rule.on.join(", ")}`;
};

const SentryFilters = (h: H, trigger: SentryTrigger) => {
  const tags = Object.entries(trigger.filters.tags ?? {});
  return h.dl
    .class(specListClass)
    .attr("aria-label", "Sentry filters")
    .children(
      SpecRow(h, "Issue events", trigger.filters.on.join(", ")),
      SpecRow(h, "Projects", listOrAny(trigger.filters.projects)),
      SpecRow(h, "Environments", listOrAny(trigger.filters.environments)),
      SpecRow(h, "Levels", listOrAny(trigger.filters.levels)),
      SpecRow(
        h,
        "Tags",
        tags.length === 0
          ? "any"
          : tags.map(([key, values]) => `${key}: ${values.join(", ")}`).join("; "),
      ),
      SpecRow(h, "Unhandled only", trigger.filters.unhandledOnly === true ? "yes" : "no"),
      SpecRow(h, "Min events", String(trigger.filters.minEvents ?? 1)),
      SpecRow(h, "Sentry URL", trigger.baseUrl ?? DEFAULT_SENTRY_BASE_URL),
      SpecRow(h, "Client secret", trigger.clientSecret),
      SpecRow(h, "Auth token", trigger.authToken),
    );
};

const HookUrl = (h: H, url: string) =>
  h.div
    .class(
      "flex min-w-0 items-center gap-2 rounded-md border border-border bg-background py-1 pr-1 pl-2",
    )
    .children(
      Badge(h, {
        variant: "outline",
        class: "rounded-sm px-1.5 font-mono text-[11px] text-foreground",
      }).children("POST"),
      h.code
        .class("min-w-0 flex-1 truncate font-mono text-[13px] text-foreground")
        .attrs({ title: url, "data-slot": "hook-url" })
        .children(url),
      Button(h, {
        variant: "ghost",
        size: "icon-sm",
        props: { type: "button" },
        onPress: AutomationMessage.ClickedCopyHookUrl(),
      })
        .attrs({ "aria-label": "Copy webhook URL", title: "Copy webhook URL" })
        .children(Icon(h, CopyIcon, { class: "size-3.5" })),
    );

/** What the trigger card shows: a hook example, Sentry filters, or the cron schedule. */
const TriggerDetails = (h: H, automation: Automation) => {
  const { trigger } = automation;
  const url = hookUrlOf(automation.id);
  switch (trigger.kind) {
    case "http":
      return h.div.class("flex flex-col gap-4").children(
        HookUrl(h, url),
        CodeBlock(h, { size: "sm" })
          .attr("role", "group")
          .attr("aria-label", "curl example")
          .children(
            CodeBlockHeader(h, { class: "border-b border-border pb-2" }).children(
              CodeBlockTitle(h, { class: "text-xs text-muted-foreground" }).children(
                Icon(h, TerminalIcon, { class: "size-3.5 text-faint" }),
                "curl",
              ),
              CodeBlockActions(h).children(
                CodeBlockCopyButton(h, {
                  key: "copy-curl",
                  props: { value: curlExample(url, trigger.tokenSecret) },
                }),
              ),
            ),
            CodeBlockContent(h, {
              text: curlExample(url, trigger.tokenSecret),
              wrap: true,
              class: "text-[13px] leading-5",
            }),
          ),
        trigger.tokenSecret !== undefined &&
          h.p
            .class("flex gap-2 text-[13px] text-muted-foreground")
            .attr("data-slot", "token-note")
            .children(
              Icon(h, InfoIcon, { class: "mt-0.5 size-3.5 shrink-0 text-faint" }),
              h.span.children(
                "Replace … with the value of the secret ",
                h.a
                  .class(cn(inlineLinkClass, "font-mono text-xs text-foreground"))
                  .attr("href", AppRoute.Secrets.href())
                  .children(trigger.tokenSecret),
                ", or send it in the ",
                h.code.class("font-mono text-xs text-foreground").children(TOKEN_HEADER),
                " header.",
              ),
            ),
      );
    case "sentry":
      return h.div.class("flex flex-col gap-4").children(
        HookUrl(h, url),
        h.p
          .class("flex gap-2 text-[13px] text-muted-foreground")
          .attr("data-slot", "sentry-note")
          .children(
            Icon(h, InfoIcon, { class: "mt-0.5 size-3.5 shrink-0 text-faint" }),
            h.span.children(
              "Sentry signs each webhook body with the client secret, so a plain curl is refused. Use Run now to test the workflow.",
            ),
          ),
        SentryFilters(h, trigger),
      );
    case "schedule": {
      const zone = trigger.timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
      const next = scheduleFires(parseSchedule(trigger), DateTime.nowUnsafe(), 3)
        .map((iso) => formatTimestampIn(iso, zone))
        .join(", ");
      return h.div.class("flex flex-col gap-4").children(
        h.p
          .class("flex gap-2 text-[13px] text-muted-foreground")
          .attr("data-slot", "schedule-note")
          .children(
            Icon(h, InfoIcon, { class: "mt-0.5 size-3.5 shrink-0 text-faint" }),
            h.span.children(
              "This automation runs on a cron schedule; its hook refuses requests. Use Run now to test the workflow.",
            ),
          ),
        h.dl
          .class(specListClass)
          .attr("aria-label", "Schedule")
          .children(
            SpecRow(h, "Cron expression", trigger.cron),
            SpecRow(h, "Timezone", zone),
            SpecRow(h, "Next runs", next),
          ),
      );
    }
  }
};

const TriggerCard = (h: H, automation: Automation) => {
  const { trigger } = automation;
  return Card(h, { class: "gap-4" })
    .attr("aria-labelledby", "trigger-title")
    .children(
      CardHeader(h).children(
        h.h2
          .id("trigger-title")
          .class("text-sm font-semibold tracking-[-0.01em]")
          .children(trigger.kind === "schedule" ? "Schedule" : "Webhook"),
      ),
      CardContent(h, { class: "flex flex-col gap-4" }).children(TriggerDetails(h, automation)),
    );
};

const SideCard = <V extends View.Children<AutomationMessage>>(
  h: H,
  id: string,
  title: string,
  body: V,
) =>
  Card(h, { size: "sm", class: "gap-2" })
    .attr("aria-labelledby", id)
    .children(
      CardHeader(h).children(
        h.h2.id(id).class("text-sm font-semibold tracking-[-0.01em]").children(title),
      ),
      CardContent(h).children(body),
    );

const Configuration = (h: H, automation: Automation) =>
  SideCard(h, "configuration-title", "Configuration", [
    h.dl.class(specListClass).children(
      SpecRow(h, "Repository", automation.repo),
      SpecRow(h, "Branch", automation.ref ?? "default branch", {
        mono: automation.ref !== null,
      }),
      SpecRow(h, "Workflow folder", automation.autoDir),
      SpecRow(h, "Concurrency", String(automation.concurrency)),
      SpecRow(h, "Max attempts", String(automation.maxAttempts)),
      SpecRow(h, "Dedupe", automation.dedupe),
      SpecRow(h, "Notifications", notifySummary(automation.notify)),
      SpecRow(h, "Enabled", automation.enabled ? "yes" : "no"),
    ),
  ]);

const Environment = (h: H, automation: Automation) =>
  SideCard(h, "environment-title", "Environment", [
    automation.env.length === 0
      ? h.p.class("py-1 text-[13px] text-faint").children("No environment variables.")
      : h.ul
          .class("flex flex-col gap-1 font-mono text-[13px]")
          .attr("aria-label", "Environment variables")
          .children(
            automation.env.map((variable) =>
              h.li
                .key(variable.key)
                .class("min-w-0 break-words")
                .children(
                  h.span.class("text-foreground").children(variable.key),
                  h.span.class("text-faint").children(" = "),
                  h.span.class("text-muted-foreground").children(variable.value),
                ),
            ),
          ),
  ]);

const Secrets = (h: H, automation: Automation) =>
  SideCard(h, "secrets-title", "Secrets", [
    automation.secrets.length === 0
      ? h.p.class("py-1 text-[13px] text-faint").children("No secrets bound.")
      : h.ul
          .class("flex flex-col gap-1 font-mono text-[13px]")
          .attr("aria-label", "Bound secrets")
          .children(
            automation.secrets.map((binding) =>
              h.li
                .key(binding.secret)
                .class("flex min-w-0 flex-wrap items-baseline gap-x-1.5")
                .children(
                  h.a
                    .class(cn(inlineLinkClass, "text-foreground"))
                    .attrs({
                      href: AppRoute.Secrets.href(),
                      title: `Secret ${binding.secret}`,
                    })
                    .children(binding.secret),
                  h.span.class("text-faint").children("as"),
                  h.span.class("text-muted-foreground").children(bindingEnv(binding)),
                ),
            ),
          ),
  ]);

const Times = (h: H, automation: Automation) =>
  h.dl
    .class("flex flex-col gap-1 px-1 font-mono text-xs text-faint tabular-nums")
    .children(
      h.div
        .class("flex gap-2")
        .children(
          h.dt.children("Created"),
          h.dd.children(
            h.time
              .attr("datetime", automation.createdAt)
              .children(formatTimestamp(automation.createdAt)),
          ),
        ),
      h.div
        .class("flex gap-2")
        .children(
          h.dt.children("Updated"),
          h.dd.children(
            h.time
              .attr("datetime", automation.updatedAt)
              .children(formatTimestamp(automation.updatedAt)),
          ),
        ),
    );

const NotFound = (h: H, error: AutoClientError) =>
  Empty(h, {
    class: "flex-none rounded-lg border border-dashed border-border-strong py-16",
  }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, WorkflowIcon)),
      EmptyTitle(h).children(
        error.status === 404 ? "Automation not found" : "The automation could not be read",
      ),
      EmptyDescription(h)
        .attr("role", error.status === 404 ? undefined : "alert")
        .children(
          error.status === 404
            ? "It may have been deleted. The automations list has every one there is."
            : error.message,
        ),
    ),
    EmptyContent(h).children(
      h.a
        .class(buttonVariants({ variant: "outline" }))
        .attr("href", AppRoute.Automations.href())
        .children(Icon(h, ArrowLeftIcon, { class: "size-3.5" }), "Back to automations"),
    ),
  );

type AutomationData = {
  readonly automation: AsyncResult.AsyncResult<Automation, AutoClientError>;
  readonly runs: AsyncResult.AsyncResult<ReadonlyArray<Run>, AutoClientError>;
  readonly deleting: boolean;
};

const automationView = (h: H, model: AutomationModel, data: AutomationData) => {
  const loaded = AsyncResult.value(data.automation);
  if (Option.isNone(loaded)) {
    const error = AsyncResult.error(data.automation);
    return Option.isSome(error) ? NotFound(h, error.value) : Loading(h, "Loading automation…");
  }
  const automation = loaded.value;
  const last = Option.getOrElse(AsyncResult.value(data.runs), () => [])[0];
  return h.div.class("flex flex-col").children(
    Header(h, model, automation, last),
    model.deleteError !== null && ErrorAlert(h, "mb-6").children(model.deleteError),
    h.div
      .class("grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]")
      .children(
        h.div
          .class("flex min-w-0 flex-col gap-6")
          .children(RecentRuns(h, automation, data.runs), TriggerCard(h, automation)),
        h.div
          .class("flex min-w-0 flex-col gap-4")
          .children(
            Configuration(h, automation),
            Environment(h, automation),
            Secrets(h, automation),
            Times(h, automation),
          ),
      ),
    DeleteAutomationDialog(h, {
      target:
        model.confirmingDelete === null
          ? null
          : { id: automation.id, name: model.confirmingDelete },
      deleting: data.deleting,
      keep: AutomationMessage.ClickedKeepAutomation(),
      confirm: ({ id, name }) => AutomationMessage.ConfirmedDeleteAutomation({ id, name }),
    }),
    RunNowSheet(h, {
      automation: model.runNowOpen ? automation : null,
      close: AutomationMessage.RequestedCloseRunNow(),
      queued: (response) => AutomationMessage.QueuedRunNow({ response }),
    }),
  );
};

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const AutomationPageNoDeps = Html.component({
  name: "AutomationPage",
  props: Schema.Struct({ id: AutomationId }),
  model: AutomationModel,
  message: AutomationMessage,
  queries: {
    automation: { query: GetAutomation, args: ({ props }) => ({ id: props.id }) },
    runs: { query: ListRuns, args: ({ props }) => ({ automationId: props.id }) },
  },
}).make({
  init: (): AutomationModel => ({
    menuOpen: false,
    runNowOpen: false,
    confirmingDelete: null,
    deleteError: null,
  }),
  update: {
    ClickedRunNow: ($) => $.evolve({ runNowOpen: true, menuOpen: false }),
    RequestedCloseRunNow: ($) => $.evolve({ runNowOpen: false }),
    QueuedRunNow: ($, { response }) => {
      const queued = $.send(ToastProvider, queuedRunToast(response)).evolve({ runNowOpen: false });
      return response.run === null
        ? queued
        : queued.run(
            AppNavigation.Run.push({ params: { id: response.run.id } }).pipe(Command.asNoop),
          );
    },
    RequestedOpenMenu: ($) => $.evolve({ menuOpen: true }),
    RequestedCloseMenu: ($) => $.evolve({ menuOpen: false }),
    ClickedCopyHookUrl: ($) => $.run(CopyHookUrl.make({ automationId: $.props.id })),
    CopiedHookUrl: ($, { url, copied }) => $.send(ToastProvider, copiedHookUrlToast(url, copied)),
    PickedDelete: ($, { name }) => $.evolve({ confirmingDelete: name, deleteError: null }),
    ClickedKeepAutomation: ($) => $.evolve({ confirmingDelete: null }),
    ConfirmedDeleteAutomation: ($, { id, name }) =>
      $.evolve({ confirmingDelete: null }).run(DeleteAutomation.make({ id, name })),
    SucceededDeleteAutomation: ($, { id, name }) =>
      $.send(ToastProvider, deletedToast(id, name)).run(
        AppNavigation.Automations.push().pipe(Command.asNoop),
      ),
    FailedDeleteAutomation: ($, { reason }) => $.evolve({ deleteError: reason }),
  },
  head: ($) => [
    Head.title(
      Option.match(AsyncResult.value($.queries.automation), {
        onNone: () => "Automation",
        onSome: (automation) => automation.name,
      }),
    ),
  ],
  view: (h, model) =>
    automationView(h, model, {
      automation: h.queries.automation,
      runs: h.queries.runs,
      deleting: h.isRunning(DeleteAutomation),
    }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const AutomationPage = AutomationPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetAutomation.layer, ListRuns.layer, DeleteAutomation.layer)),
);
