/**
 * A list beside the selected item's detail, as the deliveries show them: a
 * toolbar (a filter by automation and Refresh) and the list's error above
 * the list, and the detail sticky beside it. Each list item is a link to
 * its own selection (the route's search). Where the two do not fit side by
 * side, a selection takes the list's place, with a link back to it.
 */
import { Option, Schema } from "effect";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { ruledListClass, ruledRowLinkClass } from "@/components/layout";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Icon } from "@/lib/icon";
import { ArrowLeftIcon, RefreshCwIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Automation } from "../../domain/Automation.ts";
import { AutomationId } from "../../domain/Ids.ts";

/** The link back to the list, shown only while the detail takes the list's place. */
export const BackToList = Html.ref("ListDetailSection.back", "a");

/** A list item, by the id it was given. */
export const ListItem = Html.ref("ListDetailSection.item", "a");

/**
 * A plain click on a selection's link: the page selects in place, so the list
 * keeps its scroll and focus. The router would open it as a new page, from the
 * top. A click with a modifier key stays the browser's (a new tab).
 */
const onPlainClick =
  <M>(message: M) =>
  (click: {
    readonly shift: boolean;
    readonly ctrl: boolean;
    readonly alt: boolean;
    readonly meta: boolean;
  }): M | undefined =>
    click.shift || click.ctrl || click.alt || click.meta ? undefined : message;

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
  options: {
    readonly id: string;
    readonly href: string;
    readonly selected: boolean;
    readonly onSelect: M;
  },
) =>
  h.a
    .ref(ListItem.at(options.id))
    .attr("href", options.href)
    .attr("aria-current", options.selected ? "true" : undefined)
    .on("click", onPlainClick(options.onSelect), { preventDefault: true })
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
    /** An item is selected: on a narrow screen its detail replaces the list. */
    readonly selected: boolean;
    /** The link that drops the selection. */
    readonly back: { readonly href: string; readonly label: string; readonly onBack: M };
  },
) =>
  h.section
    .attr("aria-label", options.label)
    .class("grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]")
    .children(
      h.div.class(cn("flex min-w-0 flex-col gap-3", options.selected && "max-lg:hidden")).children(
        h.div.class("flex min-h-8 flex-wrap items-center justify-between gap-2").children(
          h.p.class("text-xs text-faint tabular-nums").children(options.count ?? ""),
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
      h.div.class(cn("min-w-0 lg:sticky lg:top-20", !options.selected && "max-lg:hidden")).children(
        h.a
          .ref(BackToList)
          .attr("href", options.back.href)
          .on("click", onPlainClick(options.back.onBack), { preventDefault: true })
          .class(buttonVariants({ variant: "ghost" }), "mb-3 -ml-2.5 lg:hidden")
          .children(Icon(h, ArrowLeftIcon, { class: "size-3.5" }), options.back.label),
        options.detail,
      ),
    );
