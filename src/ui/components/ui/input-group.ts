import type { ButtonElement, InputElement, InputProps } from "effect/ui/kit";
import type { Html } from "effect/ui/html";
import { cva, type VariantProps } from "class-variance-authority";
import { Button, type ButtonOptions } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea, type TextareaElement } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface ClassOption {
  readonly class?: string | undefined;
}

/**
 * A box that holds an `InputGroupInput` or `InputGroupTextarea` with addons
 * around it, and draws the focus ring and the error state for all of them.
 *
 * `InputGroup(h).children(InputGroupInput(h, { props, onUpdate }), InputGroupAddon(h).children(Icon(h, Search)))`
 */
export const InputGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "group/input-group border-input dark:bg-background has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[[data-slot][aria-invalid=true]]:border-destructive dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40 has-disabled:bg-input/50 dark:has-disabled:bg-input/80 h-8 rounded-md border transition-colors in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-disabled:opacity-50 has-[[data-slot=input-group-control]:focus-visible]:ring-3 has-[[data-slot][aria-invalid=true]]:ring-3 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5 relative flex w-full min-w-0 items-center outline-none has-[>textarea]:h-auto",
        "has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot=input-group-control]:focus-visible]:ring-[3px]",
        "has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[[data-slot][aria-invalid=true]]:border-destructive dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40",
        options.class,
      ),
    )
    .attrs({ role: "group", "data-slot": "input-group" });

export const inputGroupAddonVariants = cva(
  "text-muted-foreground h-auto gap-2 py-1.5 text-sm font-medium group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[calc(var(--radius)-5px)] [&>svg:not([class*='size-'])]:size-4 flex cursor-text items-center justify-center select-none",
  {
    variants: {
      align: {
        "inline-start": "pl-2 has-[>button]:ml-[-0.3rem] has-[>kbd]:ml-[-0.15rem] order-first",
        "inline-end": "pr-2 has-[>button]:mr-[-0.3rem] has-[>kbd]:mr-[-0.15rem] order-last",
        "block-start":
          "px-2.5 pt-2 group-has-[>input]/input-group:pt-2 [.border-b]:pb-2 order-first w-full justify-start",
        "block-end":
          "px-2.5 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2 order-last w-full justify-start",
      },
    },
    defaultVariants: { align: "inline-start" },
  },
);

/**
 * Text, icons or buttons beside or above the control. `align` places it:
 * `"inline-start"` (default), `"inline-end"`, `"block-start"` or `"block-end"`.
 * Order in the markup doesn't matter: the addon is moved by CSS `order`.
 */
export const InputGroupAddon = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & VariantProps<typeof inputGroupAddonVariants> = {},
) => {
  const align = options.align ?? "inline-start";
  return h.div
    .class(cn(inputGroupAddonVariants({ align }), options.class))
    .attrs({ role: "group", "data-slot": "input-group-addon", "data-align": align });
};

export const inputGroupButtonVariants = cva("gap-2 text-sm flex items-center shadow-none", {
  variants: {
    size: {
      xs: "h-6 gap-1 rounded-[calc(var(--radius)-3px)] px-1.5 [&>svg:not([class*='size-'])]:size-3.5",
      sm: "",
      "icon-xs": "size-6 rounded-[calc(var(--radius)-3px)] p-0 has-[>svg]:p-0",
      "icon-sm": "size-8 p-0 has-[>svg]:p-0",
    },
  },
  defaultVariants: { size: "xs" },
});

/**
 * A compact `Button` for an addon, `ghost` by default:
 * `InputGroupButton(h, { size: "icon-xs", onPress: Message.ClickedCopy() }).children(Icon(h, Copy))`.
 */
export const InputGroupButton = <Msg, R = never>(
  h: { readonly button: ButtonElement<Msg> },
  options: Omit<ButtonOptions<Msg, R>, "size"> & VariantProps<typeof inputGroupButtonVariants> = {},
): ButtonElement<Msg, R> => {
  const size = options.size ?? "xs";
  return Button(h, {
    element: options.element,
    props: options.props,
    onPress: options.onPress,
    variant: options.variant ?? "ghost",
    class: cn(inputGroupButtonVariants({ size }), options.class),
  }).attr("data-size", size);
};

/** Muted text or an icon inside an addon, such as `https://` or `USD`. */
export const InputGroupText = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(
    cn(
      "text-muted-foreground gap-2 text-sm [&_svg:not([class*='size-'])]:size-4 flex items-center [&_svg]:pointer-events-none",
      options.class,
    ),
  );

/** The group's text input: an `Input` without its own border and ring. */
export const InputGroupInput = <Msg, R = never>(
  h: { readonly input: InputElement<Msg> },
  options: {
    readonly class?: string | undefined;
    readonly element?: InputElement<Msg, R> | undefined;
    readonly props: InputProps;
    readonly onUpdate?:
      | ((event: { readonly value: string }) => NoInfer<Msg> | undefined)
      | undefined;
  },
): InputElement<Msg, R> =>
  Input(h, {
    ...options,
    class: cn(
      "rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent flex-1",
      options.class,
    ),
  }).attr("data-slot", "input-group-control");

/** The group's textarea: a `Textarea` without its own border and ring. */
export const InputGroupTextarea = <Msg, R = never>(
  h: { readonly textarea: TextareaElement<Msg> },
  options: {
    readonly class?: string | undefined;
    readonly element?: TextareaElement<Msg, R> | undefined;
    readonly props: { readonly value: string; readonly disabled?: boolean | undefined };
    readonly onUpdate?:
      | ((event: { readonly value: string }) => NoInfer<Msg> | undefined)
      | undefined;
  },
): TextareaElement<Msg, R> =>
  Textarea(h, {
    ...options,
    class: cn(
      "rounded-none border-0 bg-transparent py-2 shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent flex-1 resize-none",
      options.class,
    ),
  }).attr("data-slot", "input-group-control");
