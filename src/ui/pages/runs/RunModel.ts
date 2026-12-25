/**
 * The run page's messages and Model. The run as followed and the automations
 * (for the run's name) are its query results.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Run } from "../../../domain/Run.ts";

/** What a copy button puts on the clipboard. */
export const Copyable = Schema.Literals(["run id", "logs"]);
export type Copyable = typeof Copyable.Type;

export const RunMessage = UiSchema.TaggedEnum({
  ClickedCancel: {},
  SucceededCancel: { run: Run },
  FailedCancel: { reason: Schema.String },
  ClickedRetry: {},
  SucceededRetry: { run: Run },
  FailedRetry: { reason: Schema.String },
  ClickedCopy: { what: Copyable },
  Copied: { what: Copyable, copied: Schema.Boolean },
  ToggledWrap: { pressed: Schema.Boolean },
  /** A trace row was pressed: it opens, or closes when it is the open one. */
  ToggledSpan: { key: Schema.String },
});
export type RunMessage = typeof RunMessage.Type;

export const RunModel = Schema.Struct({
  /** Why Cancel, Retry or a copy did not go through; shown next to the actions. */
  actionError: Schema.NullOr(Schema.String),
  /** Long log lines wrap; off, the terminal scrolls sideways. */
  wrap: Schema.Boolean,
  /** The `SpanRow` key of the trace row that shows its details. */
  openSpan: Schema.NullOr(Schema.String),
});
export type RunModel = typeof RunModel.Type;

export const initModel = (): RunModel => ({ actionError: null, wrap: true, openSpan: null });
