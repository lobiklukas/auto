import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Input as KitInput } from "effect/ui/kit";

import { mergeClass } from "@/lib/utils";

/** Text inputs and textareas: black well, hairline border, white focus ring. */
export const inputClass =
  "h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.02)] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-faint hover:border-white/25 focus-visible:border-white/50 focus-visible:ring-2 focus-visible:ring-white/15 focus-visible:outline-none aria-invalid:border-destructive/70 aria-invalid:ring-2 aria-invalid:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground";

/** A multi-line input (JSON, values): the input's look, mono, taller. */
export const textareaClass = `${inputClass} h-auto min-h-24 py-2 font-mono text-[13px] leading-5`;

/** Native selects in the input's look, with a drawn chevron. */
export const selectClass =
  "h-9 min-w-0 cursor-pointer appearance-none rounded-md border border-input bg-background select-chevron pr-8 pl-3 text-sm text-foreground outline-none transition-[border-color,box-shadow] duration-150 hover:border-white/25 focus-visible:border-white/50 focus-visible:ring-2 focus-visible:ring-white/15 aria-invalid:border-destructive/70 disabled:cursor-not-allowed disabled:opacity-50";

/** Checkboxes and radios: native controls tinted to the foreground (see styles.css). */
export const checkboxClass = "size-4 shrink-0 cursor-pointer rounded-sm border-input";

export const fieldLabelClass =
  "flex items-center gap-2 text-[13px] leading-none font-medium text-foreground select-none group-data-[disabled]/field:pointer-events-none group-data-[disabled]/field:cursor-not-allowed group-data-[disabled]/field:opacity-50";

export const fieldDescriptionClass = "text-[13px] text-muted-foreground";

export const fieldWrapperClass = "group/field flex w-full flex-col gap-2";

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
export const requiredLabelClass = "after:-ml-1 after:text-faint after:content-['*']";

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
