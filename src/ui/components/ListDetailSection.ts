/**
 * A list beside the selected item's detail, as the deliveries show them: a
 * toolbar (a filter by automation and Refresh) and the list's error above
 * the list, and the detail sticky beside it. Each list item is a link to
 * its own selection (the route's search).
 */
import { Option, Schema } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { ruledListClass, ruledRowLinkClass } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Icon } from "@/lib/icon";
import { RefreshCwIcon } from "@/lib/icons";
import type { Automation } from "../../domain/Automation.ts";
import { AutomationId } from "../../domain/Ids.ts";

/** The longest Refresh shows "Refreshing…" (`Command.afterRefetch`) while the list is read again. */
export const REFRESH_BUDGET = "15 seconds";

/** An automation's name in a list of them, or its id when it is not there (deleted, or not read yet). */
export const nameOfAutomation =
  (automations: ReadonlyArray<Automation>) =>
  (id: AutomationId): string =>
    automations.find((automation) => automation.id === id)?.name ?? id;

/** A labelled select of every automation, "All automations" first. */
export const AutomationFilter = <M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly automations: ReadonlyArray<Automation>;
    readonly selected: AutomationId | null;
    readonly onChange: (automationId: AutomationId | null) => M;
  },
) => [
  h.label.attr("for", options.id).class("sr-only").children("Filter by automation"),
  NativeSelect(h, {
    value: options.selected ?? "",
    class: "w-52 max-w-full",
    onChange: ({ value }) =>
      options.onChange(Option.getOrNull(Schema.decodeUnknownOption(AutomationId)(value))),
  })
    .id(options.id)
    .children(
      NativeSelectOption(h)
        .attr("value", "")
        .selected(options.selected === null)
        .children("All automations"),
      options.automations.map((automation) =>
        NativeSelectOption(h)
          .key(automation.id)
          .attr("value", automation.id)
          .selected(options.selected === automation.id)
          .children(automation.name),
      ),
    ),
];

/** A list item: a ruled row link that selects it, marked `aria-current` while it is the selection. */
export const ListItemLink = <M>(
  h: Html.H<M>,
  options: { readonly href: string; readonly selected: boolean },
) =>
  h.a
    .attr("href", options.href)
    .attr("aria-current", options.selected ? "true" : undefined)
    .class(ruledRowLinkClass);

/** The list beside a detail: ruled rows in one border. */
export const listClass = ruledListClass;

export const ListDetailSection = <
  M,
  F extends View.Children<M>,
  L extends View.Children<M>,
  D extends View.Children<M>,
>(
  h: Html.H<M>,
  options: {
    /** The section's accessible name. */
    readonly label: string;
    /** How many items the list holds, once it is read ("12 deliveries"). */
    readonly count?: string | undefined;
    readonly filter: F;
    /** A refresh the user started is under way. */
    readonly refreshing: boolean;
    readonly onRefresh: M;
    readonly listError: string | null;
    readonly list: L;
    readonly detail: D;
  },
) =>
  h.section
    .attr("aria-label", options.label)
    .class("grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]")
    .children(
      h.div.class("flex min-w-0 flex-col gap-3").children(
        h.div.class("flex min-h-8 flex-wrap items-center justify-between gap-2").children(
          h.p.class("font-mono text-xs text-faint tabular-nums").children(options.count ?? ""),
          h.div.class("flex items-center gap-2").children(
            options.filter,
            Button(h, {
              variant: "outline",
              props: { type: "button", disabled: options.refreshing },
              onPress: options.onRefresh,
            }).children(
              Icon(h, RefreshCwIcon, {
                class: options.refreshing ? "size-3.5 animate-spin" : "size-3.5",
              }),
              options.refreshing ? "Refreshing…" : "Refresh",
            ),
          ),
        ),
        options.listError !== null && ErrorAlert(h).children(options.listError),
        options.list,
      ),
      h.div.class("min-w-0 lg:sticky lg:top-20").children(options.detail),
    );
