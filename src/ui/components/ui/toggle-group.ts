import type { Component } from "effect/ui";
import type { Html } from "effect/ui/html";
import { ToggleGroup } from "effect/ui/kit";
import { toggleVariants, type ToggleVariants } from "@/components/ui/toggle";
import { cn } from "@/lib/utils";

/** The root: owns the roving tab stop and asks for each new value with `Toggled`. Draw the parts below in its `view`. */
export { ToggleGroup };

export type ToggleGroupParts = Component.Headless.Parts<typeof ToggleGroup>;

// shadcn/ui's item classes: with no spacing, the items join into one segmented control.
const itemClass =
  "group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-2 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-end]:pr-1.5 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-start]:pl-1.5 group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-lg group-data-vertical/toggle-group:data-[spacing=0]:first:rounded-t-lg group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-lg group-data-vertical/toggle-group:data-[spacing=0]:last:rounded-b-lg shrink-0 focus:z-10 focus-visible:z-10 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-l group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-t";

/**
 * The row the items sit in. `spacing` is the gap between items in Tailwind's
 * spacing units; at `0`, the default, they join into one control.
 *
 * `ToggleGroupRoot(h, toggleGroup, { spacing: 2 }).attr("aria-label", "Text formatting").children(...)`
 */
export const ToggleGroupRoot = <Msg>(
  h: Html.H<Msg>,
  toggleGroup: ToggleGroupParts,
  options: ToggleVariants & {
    readonly spacing?: number | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  toggleGroup.root(
    h.div
      .class(
        cn(
          "rounded-lg data-[size=sm]:rounded-[min(var(--radius-md),10px)] group/toggle-group flex w-fit flex-row items-center gap-[--spacing(var(--gap))] data-vertical:flex-col data-vertical:items-stretch",
          options.class,
        ),
      )
      .attrs({
        "data-slot": "toggle-group",
        "data-variant": options.variant ?? "default",
        "data-size": options.size ?? "default",
        "data-spacing": String(options.spacing ?? 0),
        style: `--gap:${options.spacing ?? 0}`,
      }),
  );

/**
 * One item, a toggle with the toggle's variants: give it the group's
 * `variant` and `size`. Name it with text inside or an `aria-label`.
 *
 * `ToggleGroupItem(h, toggleGroup, { value: "bold", variant: "outline" }).attr("aria-label", "Toggle bold").children(Icon(h, Bold))`
 */
export const ToggleGroupItem = <Msg>(
  h: Html.H<Msg>,
  toggleGroup: ToggleGroupParts,
  options: ToggleVariants & {
    readonly value: string;
    /** The group's `spacing`, so a joined group's items share borders. `0` by default. */
    readonly spacing?: number | undefined;
    readonly class?: string | undefined;
  },
) =>
  toggleGroup.item({
    element: h.button
      .class(
        cn(
          toggleVariants({ variant: options.variant, size: options.size }),
          itemClass,
          options.class,
        ),
      )
      .attrs({
        "data-slot": "toggle-group-item",
        "data-spacing": String(options.spacing ?? 0),
        "data-variant": options.variant ?? "default",
        "data-size": options.size ?? "default",
      }),
    value: options.value,
  });
