/**
 * Views both automation pages draw: the trigger and disabled badges, the
 * last run's status, a schedule's next run, the actions menu (copy the webhook URL, edit, deliveries,
 * delete), the delete confirmation and the "Run now" sheet. Each takes the
 * page's messages, so the table and the automation's page behave alike.
 */
import { DateTime } from "effect";
import type { Html } from "effect/ui/html";
import { runStatusLook, StatusGlyph, toneText } from "@/components/status";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Icon } from "@/lib/icon";
import {
  BinIcon,
  BoltIcon,
  ClockIcon,
  CopyIcon,
  InboxIcon,
  LockIcon,
  MoreHorizontalIcon,
  PencilIcon,
  WebhookIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Automation } from "../../../domain/Automation.ts";
import type { HookResponse } from "../../../domain/Delivery.ts";
import type { Run } from "../../../domain/Run.ts";
import { parseSchedule, scheduleFires } from "../../../domain/Schedule.ts";
import { AppRoute } from "../../routes.ts";
import { RunNowForm } from "./RunNowForm.ts";

/** "HTTP", "HTTP · token", "Sentry" or "Schedule". */
export const triggerLabel = (automation: Automation): string => {
  const { trigger } = automation;
  switch (trigger.kind) {
    case "sentry":
      return "Sentry";
    case "schedule":
      return "Schedule";
    case "http":
      return trigger.tokenSecret === undefined ? "HTTP" : "HTTP · token";
  }
};

const triggerIcon = (trigger: Automation["trigger"]) => {
  switch (trigger.kind) {
    case "sentry":
      return BoltIcon;
    case "schedule":
      return ClockIcon;
    case "http":
      return trigger.tokenSecret === undefined ? WebhookIcon : LockIcon;
  }
};

/** The trigger as a chip, with `data-trigger` holding its kind. */
export const TriggerBadge = <M>(h: Html.H<M>, automation: Automation) =>
  Badge(h, { variant: "outline", class: "gap-1 rounded-md font-normal text-muted-foreground" })
    .attr("data-trigger", automation.trigger.kind)
    .children(Icon(h, triggerIcon(automation.trigger)), triggerLabel(automation));

/** When an enabled schedule fires next, after `now`; null for the other triggers and a disabled one. */
export const nextRunOf = ({ enabled, trigger }: Automation, now: DateTime.Utc): string | null =>
  enabled && trigger.kind === "schedule"
    ? (scheduleFires(parseSchedule(trigger), now, 1)[0] ?? null)
    : null;

export const DisabledBadge = <M>(h: Html.H<M>) =>
  Badge(h, { variant: "secondary", class: "rounded-md font-normal text-muted-foreground" })
    .attr("data-slot", "disabled-badge")
    .children("Disabled");

/** The last run's status, or a hollow dot when there is none; on a phone its words are for screen readers. */
export const LastRunStatus = <M>(h: Html.H<M>, last: Run | undefined) => {
  const look = last === undefined ? null : runStatusLook[last.status];
  const label = look === null ? "No runs yet" : `Last run ${look.label.toLowerCase()}`;
  return h.span
    .class(
      "flex shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap",
      look === null ? "text-faint" : toneText[look.tone],
    )
    .attrs({ title: label, "data-last-status": last?.status ?? "none" })
    .children(
      look === null
        ? h.span
            .attr("aria-hidden", "true")
            .class("mx-[3px] size-2 rounded-full border border-faint")
        : StatusGlyph(h, look),
      h.span.class("max-sm:sr-only").children(look === null ? "No runs yet" : look.label),
    );
};

/** The menu's items: what `Picked` reports, and their labels for typeahead. */
type AutomationAction = "copy-hook-url" | "edit" | "deliveries" | "delete";

const menuItems: ReadonlyArray<{ readonly value: AutomationAction; readonly label: string }> = [
  { value: "copy-hook-url", label: "Copy webhook URL" },
  { value: "edit", label: "Edit" },
  { value: "deliveries", label: "Deliveries" },
  { value: "delete", label: "Delete" },
];

/** The message for a picked item; links navigate on their own, so they answer nothing. */
export type ActionsMenuMessages<M> = {
  readonly open: M;
  readonly close: M;
  readonly copyHookUrl: M;
  readonly delete: M;
};

/**
 * The "More actions" menu of one automation, keyed by its id. Edit and
 * Deliveries are links; the others send the page's messages. A page that
 * shows Edit as its own button leaves it out with `edit: false`.
 */
export const AutomationActionsMenu = <M>(
  h: Html.H<M>,
  options: {
    readonly automation: Automation;
    readonly open: boolean;
    readonly messages: ActionsMenuMessages<M>;
    readonly edit?: boolean;
    readonly triggerVariant?: "ghost" | "outline";
  },
) => {
  const { automation, messages } = options;
  const edit = options.edit !== false;
  const hasHook = automation.trigger.kind !== "schedule";
  const items = menuItems.filter(
    (item) => (edit || item.value !== "edit") && (hasHook || item.value !== "copy-hook-url"),
  );
  return DropdownMenu(h, {
    key: automation.id,
    props: { open: options.open, items, align: "end", sideOffset: 4 },
    onEmit: {
      RequestedOpen: () => messages.open,
      RequestedClose: () => messages.close,
      Picked: ({ value }) =>
        value === "copy-hook-url"
          ? messages.copyHookUrl
          : value === "delete"
            ? messages.delete
            : undefined,
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        Button(h, {
          variant: options.triggerVariant ?? "ghost",
          size: options.triggerVariant === "outline" ? "icon" : "icon-sm",
          element: DropdownMenuTrigger(h, menu),
        })
          .attrs({ "aria-label": `More actions for ${automation.name}`, title: "More actions" })
          .children(Icon(h, MoreHorizontalIcon)),
        DropdownMenuContent(h, menu, { class: "w-52" }).children(
          hasHook &&
            DropdownMenuItem(h, menu, { value: "copy-hook-url" })
              .attr("aria-label", `Copy webhook URL of ${automation.name}`)
              .children(Icon(h, CopyIcon), "Copy webhook URL"),
          edit &&
            DropdownMenuLinkItem(h, menu, { value: "edit" })
              .attrs({
                href: AppRoute.EditAutomation.href({ params: { id: automation.id } }),
                "aria-label": `Edit ${automation.name}`,
              })
              .children(Icon(h, PencilIcon), "Edit"),
          DropdownMenuLinkItem(h, menu, { value: "deliveries" })
            .attrs({
              href: AppRoute.Deliveries.href({ search: { automation: automation.id } }),
              "aria-label": `Deliveries of ${automation.name}`,
            })
            .children(Icon(h, InboxIcon), "Deliveries"),
          DropdownMenuSeparator(h, menu),
          DropdownMenuItem(h, menu, { value: "delete", variant: "destructive" })
            .attr("aria-label", `Delete ${automation.name}`)
            .children(Icon(h, BinIcon), "Delete"),
        ),
      ),
  });
};

/** The automation Delete waits on. */
export type DeleteTarget = { readonly id: Automation["id"]; readonly name: string };

/**
 * Asks before deleting: the automation's queued runs are cancelled. Keep is
 * focused first, as the least destructive answer.
 */
export const DeleteAutomationDialog = <M>(
  h: Html.H<M>,
  options: {
    readonly target: DeleteTarget | null;
    readonly deleting: boolean;
    readonly keep: M;
    readonly confirm: (target: DeleteTarget) => M;
  },
) => {
  const { target } = options;
  return AlertDialog(h, {
    key: "delete-automation",
    props: { open: target !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.keep,
      Settled: () => undefined,
    },
    view: (alertDialog) =>
      target === null
        ? h.div.class("hidden")
        : AlertDialogContent(h, alertDialog, { class: "bg-card" }).children(
            AlertDialogHeader(h).children(
              AlertDialogTitle(h, alertDialog, { class: "font-semibold" }).children(
                `Delete ${target.name}?`,
              ),
              AlertDialogDescription(h, alertDialog, { class: "text-sm" }).children(
                "Its queued runs are cancelled and its webhook stops accepting requests. Runs already going finish.",
              ),
            ),
            AlertDialogFooter(h, { class: "bg-raised" }).children(
              Button(h, {
                variant: "outline",
                props: { type: "button" },
                onPress: options.keep,
                element: alertDialog.initialFocus(h.button),
              })
                .attr("aria-label", `Keep ${target.name}`)
                .children("Keep"),
              AlertDialogAction(h, {
                variant: "destructive",
                props: { type: "button", disabled: options.deleting },
                onPress: options.confirm(target),
              })
                .attr("aria-label", `Confirm delete ${target.name}`)
                .children(Icon(h, BinIcon, { class: "size-3.5" }), "Delete"),
            ),
          ),
  });
};

/** The "Run now" form in a sheet from the right, for `automation` while it is set. */
export const RunNowSheet = <M>(
  h: Html.H<M>,
  options: {
    readonly automation: Automation | null;
    readonly close: M;
    readonly queued: (response: HookResponse) => M;
  },
) => {
  const { automation } = options;
  return Sheet(h, {
    key: "run-now",
    props: { open: automation !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.close,
      Settled: () => undefined,
    },
    view: (sheet) =>
      automation === null
        ? h.div.class("hidden")
        : SheetContent(h, sheet, {
            side: "right",
            class: "w-full border-border bg-card sm:max-w-md data-[side=right]:sm:max-w-md",
          }).children(
            SheetHeader(h, { class: "gap-1 border-b border-border px-5 py-4" }).children(
              SheetTitle(h, sheet, { class: "text-sm font-semibold" }).children(
                `Run ${automation.name} now`,
              ),
              SheetDescription(h, sheet, { class: "text-sm" }).children(
                "Queues a manual run of the workflow with this event.",
              ),
            ),
            h.div.class(cn("flex-1 overflow-y-auto px-5 pb-5")).children(
              RunNowForm(h, {
                key: automation.id,
                props: { automation },
                onEmit: {
                  Queued: ({ response }) => options.queued(response),
                  RequestedClose: () => options.close,
                },
              }),
            ),
          ),
  });
};
