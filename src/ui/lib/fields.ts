/** A form control's problem: read from its `Validation` field, shown under it and tied to it for screen readers. */
import type { Validation } from "effect/ui";
import type { Html } from "effect/ui/html";

/** The id of a control's description (its hint or its error), for `aria-describedby`. */
export const fieldDescriptionId = (id: string) => `${id}-description`;

/** The field's first problem, or null while it has none. */
export const errorOf = <A>(field: Validation.Field<A>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

/** The error, else the hint, under a control; its id is the control's description id. */
export const Description = <M>(
  h: Html.H<M>,
  id: string,
  error: string | null,
  hint: string | undefined,
) =>
  error !== null
    ? h.p
        .attr("id", fieldDescriptionId(id))
        .class("text-[13px] text-destructive")
        .attr("data-slot", "field-error")
        .children(error)
    : hint !== undefined &&
      h.p
        .attr("id", fieldDescriptionId(id))
        .class("text-[13px] text-muted-foreground")
        .children(hint);

/** `aria-invalid` and `aria-describedby` for a control with this error or hint. */
export const describedBy = (
  id: string,
  error: string | null,
  hint?: string,
): {
  readonly "aria-invalid": "true" | undefined;
  readonly "aria-describedby": string | undefined;
} => ({
  "aria-invalid": error === null ? undefined : "true",
  "aria-describedby": error === null && hint === undefined ? undefined : fieldDescriptionId(id),
});
