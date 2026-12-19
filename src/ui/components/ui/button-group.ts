import type { Html } from "effect/ui/html";
import { Separator } from "effect/ui/kit";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const buttonGroupVariants = cva(
  "has-[>[data-slot=button-group]]:gap-2 has-[select[aria-hidden=true]:last-child]:[&>[data-slot=select-trigger]:last-of-type]:rounded-r-lg flex w-fit items-stretch *:focus-visible:relative *:focus-visible:z-10 [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1",
  {
    variants: {
      orientation: {
        horizontal:
          "[&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-lg! *:data-slot:rounded-r-none [&>[data-slot]~[data-slot]]:rounded-l-none [&>[data-slot]~[data-slot]]:border-l-0",
        vertical:
          "[&>[data-slot]:not(:has(~[data-slot]))]:rounded-b-lg! flex-col *:data-slot:rounded-b-none [&>[data-slot]~[data-slot]]:rounded-t-none [&>[data-slot]~[data-slot]]:border-t-0",
      },
    },
    defaultVariants: {
      orientation: "horizontal",
    },
  },
);

export type ButtonGroupVariants = VariantProps<typeof buttonGroupVariants>;

interface ClassOption {
  readonly class?: string | undefined;
}

/**
 * Buttons joined into one control: `ButtonGroup(h).children(Button(h, { variant: "outline" }).children("Archive"), ...)`.
 * Nest groups to space them apart.
 */
export const ButtonGroup = <Msg>(h: Html.H<Msg>, options: ButtonGroupVariants & ClassOption = {}) =>
  h.div.class(cn(buttonGroupVariants({ orientation: options.orientation }), options.class)).attrs({
    role: "group",
    "data-slot": "button-group",
    "data-orientation": options.orientation ?? undefined,
  });

/** A label or icon inside the group: `ButtonGroupText(h).children("https://")`. */
export const ButtonGroupText = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "bg-muted gap-2 rounded-lg border px-2.5 text-sm font-medium [&_svg:not([class*='size-'])]:size-4 flex items-center [&_svg]:pointer-events-none",
      options.class,
    ),
  );

/** A divider between two buttons of a group, for buttons without a border. Vertical by default. */
export const ButtonGroupSeparator = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly orientation?: "horizontal" | "vertical" | undefined } = {},
) =>
  Separator(h, { props: { orientation: options.orientation ?? "vertical" } })
    .class(
      cn(
        "bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        "bg-input relative self-stretch data-horizontal:mx-px data-horizontal:w-auto data-vertical:my-px data-vertical:h-auto",
        options.class,
      ),
    )
    .attrs({ role: "none", "data-slot": "button-group-separator" });
