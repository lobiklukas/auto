import type { Component, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { RadioGroup as RadioGroupPrimitive } from "effect/ui/kit";
import { Icon } from "@/lib/icon";
import { cn } from "@/lib/utils";
import { CircleIcon } from "@/lib/icons";

export type RadioGroupParts = Component.Headless.Parts<typeof RadioGroupPrimitive>;

interface ClassOption {
  readonly class?: string | undefined;
}

/** The group, a grid of radios. Name it with `aria-label` or `aria-labelledby`. */
export const RadioGroupRoot = <Msg>(
  h: Html.H<Msg>,
  radioGroup: RadioGroupParts,
  options: ClassOption = {},
) =>
  radioGroup
    .root(h.div.class(cn("grid gap-2 w-full", options.class)))
    .attr("data-slot", "radio-group");

/**
 * One radio, with its dot, for an entry of the `items` prop. Name it with a
 * `Label` pointing at its `id`, or wrap both in a label.
 *
 * `RadioGroupItem(h, radioGroup, { value: "comfortable" }).attr("id", "r2")`
 */
export const RadioGroupItem = <Msg>(
  h: Html.H<Msg>,
  radioGroup: RadioGroupParts,
  options: ClassOption & { readonly value: string },
) =>
  radioGroup
    .radio({
      element: h.button.class(
        cn(
          "border-input dark:bg-background data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary data-checked:border-primary aria-invalid:aria-checked:border-primary aria-invalid:border-destructive focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 dark:aria-invalid:border-destructive/50 flex size-4 rounded-full focus-visible:ring-3 aria-invalid:ring-3 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input group-has-[:focus-visible]/field-label:data-checked:border-primary group/radio-group-item peer relative aspect-square shrink-0 border outline-none after:absolute after:-inset-x-3 after:-inset-y-2 disabled:cursor-not-allowed disabled:opacity-50",
          options.class,
        ),
      ),
      value: options.value,
    })
    .attr("data-slot", "radio-group-item")
    .children(
      radioGroup
        .indicator({
          element: h.span.class("flex size-4 items-center justify-center"),
          value: options.value,
        })
        ?.attr("data-slot", "radio-group-indicator")
        .children(
          Icon(h, CircleIcon, {
            class:
              "bg-primary-foreground absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full",
          }),
        ),
    );

/**
 * A radio group, styled as shadcn/ui's: a radio and a label for each option.
 *
 * ```ts
 * RadioGroup(h, {
 *   props: { value: model.density, items: [{ value: "default" }, { value: "compact" }] },
 *   labels: { default: "Default", compact: "Compact" },
 *   attrs: { "aria-label": "Density" },
 *   onEmit: { Picked: ({ value }) => Message.PickedDensity({ value }) }
 * })
 * ```
 */
export const RadioGroup = <Msg>(
  h: Html.H<Msg>,
  options: View.Child.Options<
    typeof RadioGroupPrimitive.props.Type,
    typeof RadioGroupPrimitive.events.Type,
    NoInfer<Msg>
  > & {
    /** The text beside each radio, by value. */
    readonly labels: Readonly<Record<string, string>>;
    readonly class?: string | undefined;
    readonly attrs?: Readonly<Record<string, string | undefined>> | undefined;
  },
) => {
  const { labels, class: className, attrs, ...child } = options;
  return RadioGroupPrimitive(h, {
    ...child,
    view: (radioGroup) =>
      RadioGroupRoot(h, radioGroup, { class: className })
        .attrs(attrs ?? {})
        .children(
          child.props.items.map(({ value }) =>
            h.label
              .key(value)
              .class("flex items-center gap-3 text-sm leading-none font-medium select-none")
              .children(RadioGroupItem(h, radioGroup, { value }), labels[value] ?? value),
          ),
        ),
  });
};

export { RadioGroupPrimitive };
