/** The deliveries page's view: the filter, the list, and the selected delivery's detail. */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { formatEvent, formatTimestamp } from "@/lib/format";
import type { Delivery, DeliveryStatus } from "../../../domain/Delivery.ts";
import type { AutomationId } from "../../../domain/Ids.ts";
import { AppRoute } from "../../routes.ts";
import { LoadDeliveries, LoadDelivery, ReplayDelivery } from "./commands.ts";
import { DeliveriesMessage, type DeliveriesModel } from "./DeliveriesModel.ts";

type H = Html.H<DeliveriesMessage>;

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

const DeliveryList = (h: H, model: DeliveriesModel, nameOf: (id: AutomationId) => string) => {
  if (h.isRunning(LoadDeliveries) && model.deliveries.length === 0) {
    return h.p.class("text-sm text-muted-foreground").children("Loading deliveries…");
  }
  if (model.deliveries.length === 0) {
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
      model.deliveries.map((delivery) => {
        const selected = delivery.id === model.selectedId;
        return h.li.key(delivery.id).children(
          h.button
            .attr("type", "button")
            .attr("aria-pressed", selected ? "true" : "false")
            .class(
              "w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              selected ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50",
            )
            .on("click", DeliveriesMessage.ClickedDelivery({ id: delivery.id }))
            .children(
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
                h.p
                  .class("mt-1 break-words text-xs text-muted-foreground")
                  .children(delivery.reason),
            ),
        );
      }),
    );
};

const RunLink = (h: H, model: DeliveriesModel, delivery: Delivery) => {
  if (delivery.runId === null) return "—";
  const status = model.detailRun?.id === delivery.runId ? ` (${model.detailRun.status})` : "";
  return h.a
    .class("underline")
    .attr("href", AppRoute.Overview.href({ search: { run: delivery.runId } }))
    .children(`${delivery.runId}${status}`);
};

const DeliveryDetail = (h: H, model: DeliveriesModel, nameOf: (id: AutomationId) => string) => {
  const delivery = model.detail;
  if (delivery === null) {
    return h.p
      .class("text-sm text-muted-foreground")
      .children(
        model.selectedId !== null && h.isRunning(LoadDelivery)
          ? "Loading delivery…"
          : "Select a delivery to see its request, its event and its run.",
      );
  }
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
        Fact(h, "Run", RunLink(h, model, delivery)),
      ),
    Json(h, "Headers", delivery.headers),
    Json(h, "Body", delivery.body),
    Json(h, "Event", delivery.event),
  );
};

export const DeliveriesView = (h: H, model: DeliveriesModel) => {
  const nameOf = (id: AutomationId): string =>
    model.automations.find((automation) => automation.id === id)?.name ?? id;
  const refreshing = h.isRunning(LoadDeliveries);
  return h.section
    .attr("aria-label", "Deliveries")
    .class("flex flex-col gap-4")
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-3").children(
        h.h2.class("text-lg font-medium").children("Deliveries"),
        h.div.class("flex items-center gap-2").children(
          h.label
            .attr("for", "delivery-filter")
            .class("text-sm text-muted-foreground")
            .children("Filter by automation"),
          h.select
            .id("delivery-filter")
            .class("h-8 rounded-lg border border-border bg-card px-2 text-sm")
            .value(model.filter ?? "")
            .on("change", ({ value }) => DeliveriesMessage.ChangedFilter({ value }))
            .children(
              h.option
                .attr("value", "")
                .selected(model.filter === null)
                .children("All automations"),
              model.automations.map((automation) =>
                h.option
                  .key(automation.id)
                  .attr("value", automation.id)
                  .selected(model.filter === automation.id)
                  .children(automation.name),
              ),
            ),
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button", disabled: refreshing },
            onPress: DeliveriesMessage.ClickedRefresh(),
          }).children(refreshing ? "Refreshing…" : "Refresh"),
        ),
      ),
      model.notice !== null &&
        h.p
          .attr("role", "status")
          .class("rounded-lg border border-border bg-card px-3 py-2 text-sm")
          .children(model.notice),
      model.listError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(model.listError),
      h.div.class("grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]").children(
        h.div.class("min-w-0").children(DeliveryList(h, model, nameOf)),
        h.section
          .attr("aria-label", "Delivery detail")
          .class(
            "flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-card",
          )
          .children(
            h.h3.class("text-base font-medium").children("Delivery detail"),
            model.detailError !== null &&
              h.p
                .attr("role", "alert")
                .class("text-sm text-destructive")
                .children(model.detailError),
            DeliveryDetail(h, model, nameOf),
          ),
      ),
    );
};
