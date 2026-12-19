/** The deliveries page's view: the filter, the list, and the selected delivery's detail. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Alert, Notice } from "@/components/ui/alert";
import { Fact, factGridClass, Loading, panelClass } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Icon } from "@/components/ui/icon";
import { DeliveryStatusLabel } from "@/components/ui/status";
import { formatEvent, formatTimestamp } from "@/lib/format";
import { failureMessage } from "@/lib/results";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { Delivery, DeliveryStatus } from "../../../domain/Delivery.ts";
import type { AutomationId } from "../../../domain/Ids.ts";
import {
  AutomationFilter,
  ListDetailSection,
  ListItemLink,
  listClass,
  nameOfAutomation,
} from "@/components/ListDetailSection";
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

/** A machine value shown verbatim in a row (the source). */
const sourceChipClass =
  "inline-flex h-5 shrink-0 items-center rounded-sm border border-border bg-raised px-1.5 font-mono text-[11px] text-muted-foreground";

/** A list row's time: the date and time without the year and zone; the full timestamp is its title. */
const RowTime = (h: H, iso: string) => {
  const full = formatTimestamp(iso);
  return h.time
    .attr("datetime", iso)
    .attr("title", full)
    .class("shrink-0 font-mono text-xs text-muted-foreground tabular-nums")
    .children(full.replace(/^\d{4}-/, "").replace(/ UTC$/, ""));
};

/** A JSON value in a terminal well: a header strip with its label, then the text. */
const CodeBlock = (h: H, label: string, value: unknown) =>
  h.div
    .class("flex min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background")
    .children(
      h.div
        .class("flex h-8 items-center gap-2 border-b border-border px-3")
        .children(
          Icon(h, "terminal").class("size-3.5 text-faint"),
          h.h4.class("text-xs font-medium text-muted-foreground").children(label),
        ),
      h.pre
        .attr("aria-label", label)
        .class(
          "max-h-80 overflow-auto px-3 py-2.5 font-mono text-[13px] leading-5 whitespace-pre-wrap break-words text-foreground",
        )
        .children(formatEvent(value)),
    );

const DeliveryList = (h: H, data: DeliveriesData, nameOf: (id: AutomationId) => string) => {
  if (AsyncResult.isInitial(data.deliveries)) {
    return Loading(h, "Loading deliveries…");
  }
  const deliveries = AsyncResult.getOrElse(data.deliveries, () => []);
  if (deliveries.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Media(h, { variant: "icon" }).children(Icon(h, "inbox")),
        Empty.Title(h).children("No deliveries yet"),
        Empty.Description(h).children(
          "Every request to an automation's hook shows here, with why it was accepted, ignored or rejected.",
        ),
      ),
    );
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
                  h.span.class(sourceChipClass).children(delivery.source),
                ),
              delivery.reason !== null &&
                h.span
                  .class("truncate text-xs text-muted-foreground")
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
    .class(
      "underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
    )
    .attr("href", AppRoute.Overview.href({ search: { run: delivery.runId } }))
    .children(`${delivery.runId}${status}`);
};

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
      Icon(h, "circleAlert").class(
        failed ? "mt-0.5 size-3.5 shrink-0" : "mt-0.5 size-3.5 shrink-0 text-muted-foreground",
      ),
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
      .class("flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3")
      .children(
        h.div
          .class("flex min-w-0 items-center gap-3")
          .children(
            h.h3.class("sr-only").children("Delivery detail"),
            DeliveryStatusLabel(h, delivery.status),
            h.p.class("truncate font-mono text-[13px] text-foreground").children(delivery.id),
          ),
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { type: "button", disabled: replaying || delivery.status === "rejected" },
          onPress: DeliveriesMessage.ClickedReplay({ id: delivery.id }),
        }).children(
          Icon(h, replaying ? "loader" : "rotate").class(
            replaying ? "size-3.5 animate-spin" : "size-3.5",
          ),
          replaying ? "Replaying…" : "Replay",
        ),
      ),
    h.div.class("flex flex-col gap-5 p-4").children(
      delivery.status === "rejected" &&
        h.p
          .class("text-xs text-muted-foreground")
          .children("A rejected delivery kept no body, so it cannot be replayed."),
      h.dl.class(factGridClass).children(
        Fact(h, "Automation", nameOf(delivery.automationId), { mono: false }),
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
      CodeBlock(h, "Body", delivery.body),
      CodeBlock(h, "Headers", delivery.headers),
      CodeBlock(h, "Event", delivery.event),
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
  const errorAlert = error !== null && h.div.class("px-4 pt-4").children(Alert(h).children(error));
  if (selected !== undefined && Option.isSome(detail)) {
    const [header, body] = DeliveryFacts(h, detail.value, nameOf);
    return [header, errorAlert, body];
  }
  return [
    h.div
      .class("flex h-14 items-center border-b border-border px-4")
      .children(h.h3.class("text-[13px] font-medium").children("Delivery detail")),
    errorAlert,
    h.div
      .class("px-4 py-8")
      .children(
        selected !== undefined && AsyncResult.isInitial(data.delivery)
          ? Loading(h, "Loading delivery…")
          : h.p
              .class("flex items-center gap-2 text-[13px] text-muted-foreground")
              .children(
                Icon(h, "inbox").class("size-4 text-faint"),
                "Select a delivery to see its request, its event and its run.",
              ),
      ),
  ];
};

export const DeliveriesView = (h: H, model: DeliveriesModel, data: DeliveriesData) => {
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  const nameOf = nameOfAutomation(automations);
  return h.div.class("flex flex-col gap-4").children(
    model.notice !== null && Notice(h).children(model.notice),
    ListDetailSection(h, {
      title: "Deliveries",
      count: AsyncResult.isSuccess(data.deliveries) ? data.deliveries.value.length : undefined,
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
        h.section
          .attr("aria-label", "Delivery detail")
          .class(panelClass, "flex flex-col overflow-hidden")
          .children(DeliveryDetailPanel(h, model, data, nameOf)),
      ],
    }),
  );
};
