import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Input as KitInput } from "effect/ui/kit";

import { mergeClass } from "@/lib/utils";

export const inputClass =
  "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 h-8 rounded-lg border bg-transparent px-2.5 py-1 text-base transition-colors file:h-6 file:text-sm file:font-medium focus-visible:ring-3 aria-invalid:ring-3 md:text-sm aria-disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50 data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-disabled:bg-input/50 data-disabled:bg-input/50 dark:aria-disabled:bg-input/80 dark:data-disabled:bg-input/80 w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

export const selectClass = "h-8 rounded-lg border border-border bg-card px-2 text-sm";

export const fieldLabelClass =
  "gap-2 text-sm leading-none font-medium group-data-[disabled]:opacity-50 flex items-center select-none group-data-[disabled]/field:pointer-events-none group-data-[disabled]/field:cursor-not-allowed group-data-[disabled]/field:opacity-50";

export const fieldDescriptionClass = "text-sm text-muted-foreground";

export const fieldWrapperClass = "group/field flex flex-col gap-1.5 w-full";

export const fieldDescriptionId = (id: string) => `${id}-description`;

export type FieldOptions = Readonly<{
  id: string;
  label: string;
  description?: string;
  hasExternalDescription?: boolean;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
}>;

type FieldControlAttrs = Readonly<{
  id: string;
  "data-slot": string;
  "aria-invalid": "true" | undefined;
  "aria-required": "true" | undefined;
  "aria-describedby": string | undefined;
}>;

export const fieldControlAttrs = (options: FieldOptions): FieldControlAttrs => ({
  id: options.id,
  "data-slot": "input",
  "aria-invalid": options.invalid === true ? "true" : undefined,
  "aria-required": options.required === true ? "true" : undefined,
  "aria-describedby":
    options.description !== undefined || options.hasExternalDescription === true
      ? fieldDescriptionId(options.id)
      : undefined,
});

/** Marks a required field's label with a star for the eye; the control's `aria-required` tells screen readers. */
export const requiredLabelClass = "after:ml-0.5 after:text-destructive after:content-['*']";

export const FieldFrame = <M, C extends View.Children<M>[number]>(
  h: Html.H<M>,
  options: FieldOptions,
  control: C,
) =>
  h.div
    .class(fieldWrapperClass)
    .attr("data-disabled", options.disabled === true ? "" : undefined)
    .children(
      h.label
        .attrs({ for: options.id, "data-slot": "label" })
        .class(fieldLabelClass, options.required === true && requiredLabelClass)
        .children(options.label),
      control,
      options.description !== undefined &&
        h.span
          .attr("id", fieldDescriptionId(options.id))
          .class(fieldDescriptionClass)
          .children(options.description),
    );

export type InputOptions<M> = FieldOptions &
  Readonly<{
    value: string;
    onUpdate?: (value: string) => M;
  }>;

export const Input = <M>(h: Html.H<M>, options: InputOptions<M>) => {
  const { onUpdate } = options;
  return KitInput(h, {
    props: { value: options.value, disabled: options.disabled === true },
    ...(onUpdate === undefined ? {} : { onUpdate: ({ value }) => onUpdate(value) }),
  })
    .attrs(fieldControlAttrs(options))
    .forward(mergeClass(inputClass))
    .forward((input) => FieldFrame(h, options, input));
};
