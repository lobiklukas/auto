import { Toggle as TogglePrimitive, type ToggleElement, type ToggleProps } from "effect/ui/kit";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const toggleVariants = cva(
  "hover:text-foreground aria-pressed:bg-muted focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive data-[state=on]:bg-muted gap-1 rounded-lg text-sm font-medium transition-all [&_svg:not([class*='size-'])]:size-4 group/toggle inline-flex items-center justify-center whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border-input hover:bg-muted border bg-transparent",
      },
      size: {
        default:
          "h-8 min-w-8 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        sm: "h-7 min-w-7 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 min-w-9 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type ToggleVariants = VariantProps<typeof toggleVariants>;

export interface ToggleOptions<Msg, R> extends ToggleVariants {
  /** Extra classes, merged with the variant's by `cn`. */
  readonly class?: string | undefined;
  /** A `<button>` builder to style, such as a part: `tooltip.trigger(h.button)`. */
  readonly element?: ToggleElement<Msg, R> | undefined;
  readonly props: ToggleProps;
  /** The message a click sends, from the value the user asked for. */
  readonly onToggle?:
    | ((event: { readonly pressed: boolean }) => NoInfer<Msg> | undefined)
    | undefined;
}

/**
 * A two-state button with shadcn/ui's variants, on the kit's `Toggle`. Name it
 * with text inside or an `aria-label`.
 *
 * ```ts
 * Toggle(h, { props: { pressed: model.italic }, onToggle: ({ pressed }) => Message.ToggledItalic({ pressed }) })
 *   .attr("aria-label", "Toggle italic")
 *   .children(Icon(h, Italic))
 * ```
 */
export const Toggle = <Msg, R = never>(
  h: { readonly button: ToggleElement<Msg> },
  options: ToggleOptions<Msg, R>,
): ToggleElement<Msg, R> =>
  TogglePrimitive(h, { element: options.element, props: options.props, onToggle: options.onToggle })
    .class(cn(toggleVariants({ variant: options.variant, size: options.size }), options.class))
    .attr("data-slot", "toggle");
