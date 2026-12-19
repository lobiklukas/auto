/** The deliveries page's view: the filter, the list, and the selected delivery's detail. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Fact, factGridClass, Loading, PageHeader } from "@/components/layout";
import {
  AutomationFilter,
  ListDetailSection,
  ListItemLink,
  listClass,
  nameOfAutomation,
} from "@/components/ListDetailSection";
import { DeliveryStatusLabel } from "@/components/status";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { formatJson, formatShortTime, formatTimestamp } from "@/lib/format";
import { Icon } from "@/lib/icon";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  InboxIcon,
  Loader2Icon,
  RotateCcwIcon,
  TerminalIcon,
} from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { Delivery, DeliveryStatus } from "../../../domain/Delivery.ts";
import type { AutomationId } from "../../../domain/Ids.ts";
import type { DeliveryDetail } from "../../deliveries/GetDelivery.ts";
import { RefreshDeliveries } from "../../deliveries/ListDeliveries.ts";
import { AppRoute } from "../../routes.ts";
import { ReplayDelivery } from "./commands.ts";
import {
  DeliveriesMessage,
  type DeliveriesModel,
  type DeliveriesRoute,
} from "./DeliveriesModel.ts";

type H = Html.H<DeliveriesMessage>;

/** The page's route and what its queries hold. */
export type DeliveriesData = {
  readonly route: DeliveriesRoute;
  readonly automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, AutoClientError>;
  readonly deliveries: AsyncResult.AsyncResult<ReadonlyArray<Delivery>, AutoClientError>;
  readonly delivery: AsyncResult.AsyncResult<DeliveryDetail, AutoClientError>;
};

/** An inline link in running text: underlined, the underline brightening on hover. */
const inlineLinkClass =
  "underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** The source (http, sentry, schedule, manual), verbatim. */
const SourceBadge = (h: H, source: Delivery["source"]) =>
  Badge(h, {
    variant: "outline",
    class: "rounded-sm px-1.5 font-mono text-[11px] font-normal text-muted-foreground",
  }).children(source);

/** A list row's time: compact, with the full timestamp as its title. */
const RowTime = (h: H, iso: string) =>
  h.time
    .attr("datetime", iso)
    .attr("title", formatTimestamp(iso))
    .class("shrink-0 font-mono text-xs text-muted-foreground tabular-nums")
    .children(formatShortTime(iso));

/** A JSON value in a terminal well, with its label in a header strip and a copy button. */
const JsonBlock = (h: H, label: string, value: unknown) => {
  const text = formatJson(value);
  return CodeBlock(h, { size: "sm" })
    .attr("role", "group")
    .attr("aria-label", label)
    .children(
      CodeBlockHeader(h, { class: "border-b border-border pb-2" }).children(
        CodeBlockTitle(h, { class: "text-xs text-muted-foreground" }).children(
          Icon(h, TerminalIcon, { class: "size-3.5 text-faint" }),
          label,
        ),
        CodeBlockActions(h).children(
          CodeBlockCopyButton(h, { key: `copy-${label}`, props: { value: text } }),
        ),
      ),
      CodeBlockContent(h, { text, wrap: true, class: "max-h-80 text-[13px] leading-5" }),
    );
};

const EmptyDeliveries = (h: H, automation: AutomationId | undefined) =>
  Empty(h, { class: "rounded-lg border border-dashed border-border py-10" }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, InboxIcon)),
      EmptyTitle(h).children("No deliveries yet"),
      EmptyDescription(h).children(
        "Every request to a hook lands here with its verdict. Fire one with ",
        h.code
          .class("font-mono text-xs break-all text-foreground")
          .children(`curl -X POST "$AUTO_URL/hooks/${automation ?? "<automation-id>"}" -d '{}'`),
        ".",
      ),
    ),
    EmptyContent(h).children(
      h.a
        .attr("href", AppRoute.Automations.href())
        .class(buttonVariants({ variant: "outline" }))
        .children("Open automations", Icon(h, ArrowRightIcon, { class: "size-3.5" })),
    ),
  );

const DeliveryList = (h: H, data: DeliveriesData, nameOf: (id: AutomationId) => string) => {
  if (AsyncResult.isInitial(data.deliveries)) {
    return Loading(h, "Loading deliveries…");
  }
  const deliveries = AsyncResult.getOrElse(data.deliveries, () => []);
  if (deliveries.length === 0) {
    return EmptyDeliveries(h, data.route.search.automation);
  }
  return h.ul
    .attr("aria-label", "Delivery history")
    .class(listClass)
    .children(
      deliveries.map((delivery) =>
        h.li.key(delivery.id).children(
          ListItemLink(h, {
            href: AppRoute.Deliveries.href({
              search: { ...data.route.search, delivery: delivery.id },
            }),
            selected: delivery.id === data.route.search.delivery,
          }).children(
            h.span
              .class("w-[5.25rem] shrink-0 self-start")
              .children(DeliveryStatusLabel(h, delivery.status)),
            h.span.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
              h.span
                .class("flex h-6 min-w-0 items-center gap-2")
                .children(
                  h.span
                    .class("truncate text-sm font-medium text-foreground")
                    .children(nameOf(delivery.automationId)),
                  SourceBadge(h, delivery.source),
                ),
              delivery.reason !== null &&
                h.span
                  .class("truncate text-[13px] text-muted-foreground")
                  .attr("title", delivery.reason)
                  .children(delivery.reason),
              // On a phone the time goes under the name, which keeps its width.
              h.span.class("sm:hidden").children(RowTime(h, delivery.receivedAt)),
            ),
            h.span
              .class("hidden h-6 items-center self-start sm:flex")
              .children(RowTime(h, delivery.receivedAt)),
          ),
        ),
      ),
    );
};

const RunLink = (h: H, { delivery, run }: DeliveryDetail) => {
  if (delivery.runId === null) return "—";
  const status = run?.id === delivery.runId ? ` (${run.status})` : "";
  return h.a
    .class(inlineLinkClass)
    .attr("href", AppRoute.Run.href({ params: { id: delivery.runId } }))
    .children(`${delivery.runId}${status}`);
};

const AutomationLink = (h: H, id: AutomationId, name: string) =>
  h.a
    .class(inlineLinkClass)
    .attr("href", AppRoute.Automation.href({ params: { id } }))
    .children(name);

/** Why the delivery was ignored, rejected or failed, as the server said it. */
const ReasonCallout = (h: H, status: DeliveryStatus, reason: string) => {
  const failed = status === "rejected" || status === "failed";
  return h.div
    .class(
      "flex items-start gap-2 rounded-md border px-3 py-2 text-[13px]",
      failed
        ? "border-destructive/25 bg-destructive/[0.06] text-destructive"
        : "border-border-strong bg-raised text-foreground",
    )
    .children(
      Icon(h, AlertCircleIcon, {
        class: failed
          ? "mt-0.5 size-3.5 shrink-0"
          : "mt-0.5 size-3.5 shrink-0 text-muted-foreground",
      }),
      h.p
        .class("min-w-0 break-words")
        .children(h.span.class("sr-only").children("Reason: "), reason),
    );
};

const DeliveryFacts = (h: H, detail: DeliveryDetail, nameOf: (id: AutomationId) => string) => {
  const { delivery } = detail;
  const replaying = h.isRunning(ReplayDelivery);
  return [
    h.div
      .class("flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 pb-3")
      .children(
        h.div
          .class("flex min-w-0 items-center gap-3")
          .children(
            h.h2.class("sr-only").children("Delivery detail"),
            DeliveryStatusLabel(h, delivery.status),
            h.p.class("truncate font-mono text-[13px] text-foreground").children(delivery.id),
          ),
        Button(h, {
          variant: "outline",
          props: { type: "button", disabled: replaying || delivery.status === "rejected" },
          onPress: DeliveriesMessage.ClickedReplay({ id: delivery.id }),
        }).children(
          Icon(h, replaying ? Loader2Icon : RotateCcwIcon, {
            class: replaying ? "size-3.5 animate-spin" : "size-3.5",
          }),
          replaying ? "Replaying…" : "Replay",
        ),
      ),
    h.div.class("flex flex-col gap-5 px-4").children(
      delivery.status === "rejected" &&
        h.p
          .class("text-xs text-muted-foreground")
          .children("A rejected delivery kept no body, so it cannot be replayed."),
      h.dl.class(factGridClass).children(
        Fact(
          h,
          "Automation",
          AutomationLink(h, delivery.automationId, nameOf(delivery.automationId)),
          { mono: false },
        ),
        Fact(h, "Source", delivery.source),
        // Timestamps and the run take a whole row on a phone rather than truncate.
        Fact(h, "Received", formatTimestamp(delivery.receivedAt), {
          className: "col-span-2 sm:col-span-1",
        }),
        Fact(h, "Evaluated", formatTimestamp(delivery.evaluatedAt), {
          className: "col-span-2 sm:col-span-1",
        }),
        Fact(h, "Run", RunLink(h, detail), {
          className: "col-span-2 [&>dd]:whitespace-normal",
        }),
        Fact(h, "Dedupe key", delivery.dedupeKey ?? "—"),
      ),
      delivery.reason !== null && ReasonCallout(h, delivery.status, delivery.reason),
      JsonBlock(h, "Body", delivery.body),
      JsonBlock(h, "Headers", delivery.headers),
      JsonBlock(h, "Event", delivery.event),
    ),
  ];
};

/** The selected delivery: loading, why it could not be read or replayed, or its facts and Replay. */
const DeliveryDetailPanel = (
  h: H,
  model: DeliveriesModel,
  data: DeliveriesData,
  nameOf: (id: AutomationId) => string,
) => {
  const selected = data.route.search.delivery;
  const detail = AsyncResult.value(data.delivery);
  const replayError =
    model.replayError !== null && model.replayError.delivery === selected
      ? model.replayError.reason
      : null;
  const error = replayError ?? failureMessage(data.delivery);
  const errorAlert = error !== null && h.div.class("px-4").children(ErrorAlert(h).children(error));
  if (selected !== undefined && Option.isSome(detail)) {
    const [header, body] = DeliveryFacts(h, detail.value, nameOf);
    return [header, errorAlert, body];
  }
  return [
    h.div
      .class("flex items-center border-b border-border px-4 pb-3")
      .children(h.h2.class("text-sm font-semibold").children("Delivery detail")),
    errorAlert,
    h.div
      .class("px-4 py-6")
      .children(
        selected !== undefined && AsyncResult.isInitial(data.delivery)
          ? Loading(h, "Loading delivery…")
          : h.p
              .class("flex items-center gap-2 text-[13px] text-muted-foreground")
              .children(
                Icon(h, InboxIcon, { class: "size-4 text-faint" }),
                "Select a delivery to see its request, its event and its run.",
              ),
      ),
  ];
};

export const DeliveriesView = (h: H, model: DeliveriesModel, data: DeliveriesData) => {
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  const nameOf = nameOfAutomation(automations);
  const count = AsyncResult.isSuccess(data.deliveries) ? data.deliveries.value.length : undefined;
  return h.div.class("flex flex-col").children(
    PageHeader(h, {
      title: "Deliveries",
      description:
        "Every request to a hook, manual run and schedule slot, recorded with its verdict.",
    }),
    ListDetailSection(h, {
      label: "Delivery list",
      count:
        count === undefined ? undefined : `${count} ${count === 1 ? "delivery" : "deliveries"}`,
      filter: AutomationFilter(h, {
        id: "delivery-filter",
        automations,
        selected: data.route.search.automation ?? null,
        onChange: (automationId) => DeliveriesMessage.ChangedFilter({ automationId }),
      }),
      refreshing: h.isRunning(RefreshDeliveries),
      onRefresh: DeliveriesMessage.ClickedRefresh(),
      listError: failureMessage(data.deliveries),
      list: [DeliveryList(h, data, nameOf)],
      detail: [
        Card(h, { class: "gap-4" })
          .attr("role", "region")
          .attr("aria-label", "Delivery detail")
          .children(DeliveryDetailPanel(h, model, data, nameOf)),
      ],
    }),
  );
};
