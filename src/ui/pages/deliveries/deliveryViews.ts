/** The deliveries page's view: the filter, the list, and the selected delivery's detail. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Alert, Notice } from "@/components/ui/alert";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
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

const statusVariant: Record<DeliveryStatus, BadgeVariant> = {
  pending: "outline",
  accepted: "default",
  ignored: "secondary",
  rejected: "destructive",
  failed: "destructive",
};

const StatusBadge = (h: H, status: DeliveryStatus) =>
  Badge(h, { variant: statusVariant[status] }).attr("data-status", status).children(status);

const preClass =
  "max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs";

const Json = (h: H, label: string, value: unknown) =>
  h.div
    .class("flex flex-col gap-1")
    .children(
      h.h4.class("text-sm font-medium").children(label),
      h.pre.attr("aria-label", label).class(preClass).children(formatEvent(value)),
    );

const Fact = (h: H, label: string, value: View.Children<DeliveriesMessage, never>[number]) =>
  h.div.children(
    h.dt.class("text-muted-foreground").children(label),
    h.dd.class("break-all font-mono").children(value),
  );

const DeliveryList = (h: H, data: DeliveriesData, nameOf: (id: AutomationId) => string) => {
  if (AsyncResult.isInitial(data.deliveries)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading deliveries…");
  }
  const deliveries = AsyncResult.getOrElse(data.deliveries, () => []);
  if (deliveries.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No deliveries yet"),
        Empty.Description(h).children(
          "Every request to an automation's hook shows here, with why it was accepted, ignored or rejected.",
        ),
      ),
    );
  }
  return h.ul
    .attr("aria-label", "Delivery history")
    .class("flex flex-col gap-2")
    .children(
      deliveries.map((delivery) =>
        h.li.key(delivery.id).children(
          ListItemLink(h, {
            href: AppRoute.Deliveries.href({
              search: { ...data.route.search, delivery: delivery.id },
            }),
            selected: delivery.id === data.route.search.delivery,
          }).children(
            h.div
              .class("flex items-center justify-between gap-2")
              .children(
                h.div
                  .class("flex min-w-0 items-center gap-2")
                  .children(
                    StatusBadge(h, delivery.status),
                    h.span
                      .class("truncate text-sm font-medium")
                      .children(nameOf(delivery.automationId)),
                  ),
                h.span
                  .class("shrink-0 font-mono text-xs text-muted-foreground")
                  .children(formatTimestamp(delivery.receivedAt)),
              ),
            delivery.reason !== null &&
              h.p.class("mt-1 break-words text-xs text-muted-foreground").children(delivery.reason),
          ),
        ),
      ),
    );
};

const RunLink = (h: H, { delivery, run }: DeliveryDetail) => {
  if (delivery.runId === null) return "—";
  const status = run?.id === delivery.runId ? ` (${run.status})` : "";
  return h.a
    .class("underline")
    .attr("href", AppRoute.Overview.href({ search: { run: delivery.runId } }))
    .children(`${delivery.runId}${status}`);
};

const DeliveryFacts = (h: H, detail: DeliveryDetail, nameOf: (id: AutomationId) => string) => {
  const { delivery } = detail;
  const replaying = h.isRunning(ReplayDelivery);
  return h.div.class("flex flex-col gap-4").children(
    h.div.class("flex flex-wrap items-center justify-between gap-2").children(
      h.p.class("truncate font-mono text-xs text-muted-foreground").children(delivery.id),
      h.div.class("flex items-center gap-2").children(
        StatusBadge(h, delivery.status),
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { type: "button", disabled: replaying || delivery.status === "rejected" },
          onPress: DeliveriesMessage.ClickedReplay({ id: delivery.id }),
        }).children(replaying ? "Replaying…" : "Replay"),
      ),
    ),
    delivery.status === "rejected" &&
      h.p
        .class("text-xs text-muted-foreground")
        .children("A rejected delivery kept no body, so it cannot be replayed."),
    h.dl
      .class("grid grid-cols-2 gap-x-4 gap-y-2 text-sm")
      .children(
        Fact(h, "Automation", nameOf(delivery.automationId)),
        Fact(h, "Source", delivery.source),
        Fact(h, "Received", formatTimestamp(delivery.receivedAt)),
        Fact(h, "Evaluated", formatTimestamp(delivery.evaluatedAt)),
        Fact(h, "Reason", delivery.reason ?? "—"),
        Fact(h, "Dedupe key", delivery.dedupeKey ?? "—"),
        Fact(h, "Run", RunLink(h, detail)),
      ),
    Json(h, "Headers", delivery.headers),
    Json(h, "Body", delivery.body),
    Json(h, "Event", delivery.event),
  );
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
  return [
    h.h3.class("text-base font-medium").children("Delivery detail"),
    error !== null && Alert(h).children(error),
    selected === undefined || Option.isNone(detail)
      ? h.p
          .class("text-sm text-muted-foreground")
          .children(
            selected !== undefined && AsyncResult.isInitial(data.delivery)
              ? "Loading delivery…"
              : "Select a delivery to see its request, its event and its run.",
          )
      : DeliveryFacts(h, detail.value, nameOf),
  ];
};

export const DeliveriesView = (h: H, model: DeliveriesModel, data: DeliveriesData) => {
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  const nameOf = nameOfAutomation(automations);
  return h.div.class("flex flex-col gap-4").children(
    model.notice !== null && Notice(h).children(model.notice),
    ListDetailSection(h, {
      title: "Deliveries",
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
          .class("flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-card")
          .children(DeliveryDetailPanel(h, model, data, nameOf)),
      ],
    }),
  );
};
