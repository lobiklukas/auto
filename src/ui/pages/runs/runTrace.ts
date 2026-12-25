/**
 * The run's trace as a waterfall: one row per span, indented under its parent,
 * with a bar where it ran. A row opens to what went in and out, its error,
 * attributes and events. Each attempt has a time axis of its own.
 */
import type { Html } from "effect/ui/html";
import { codeChipClass } from "@/components/layout";
import { Icon } from "@/lib/icon";
import { ActivityIcon, ChevronRightIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { RunSpan } from "../../../domain/Span.ts";
import {
  aiCallOf,
  formatSpanDuration,
  spanRows,
  type SpanRow,
  spansByAttempt,
  spanWindow,
  type SpanWindow,
  traceSummary,
} from "../../../domain/spanTree.ts";
import { wellClass, wellHeaderClass, wellTitleClass } from "./runLogs.ts";
import { RunMessage } from "./RunModel.ts";
import { spanContent } from "./spanContent.ts";

type H = Html.H<RunMessage>;

/** Rows one attempt renders; `auto runs trace` prints them all. */
export const MAX_TRACE_ROWS = 1_000;

/** Deeper spans stay at this indent, so a deep trace keeps room for its names. */
const MAX_INDENT = 12;

const AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1];

/** Name, timeline and duration; the timeline is dropped on a narrow screen. */
const rowGridClass =
  "grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)_4.5rem]";

const percent = (part: number, whole: number): string =>
  `${whole === 0 ? 0 : Math.min(100, Math.max(0, (part / whole) * 100))}%`;

const Axis = (h: H, window: SpanWindow) =>
  h.div
    .attr("aria-hidden", "true")
    .class(rowGridClass, "hidden border-b border-border px-3 py-1.5 md:grid")
    .children(
      h.span,
      h.div.class("relative h-4 font-mono text-[11px] text-faint tabular-nums").children(
        AXIS_TICKS.map((tick) =>
          h.span
            .key(String(tick))
            .class(
              "absolute top-0 whitespace-nowrap",
              tick === 1 ? "-translate-x-full" : tick > 0 && "-translate-x-1/2",
            )
            .style({ left: `${tick * 100}%` })
            .children(tick === 0 ? "0" : formatSpanDuration(window.durationMs * tick)),
        ),
      ),
      h.span,
    );

const Bar = (h: H, span: RunSpan, window: SpanWindow) =>
  h.span
    .attr("aria-hidden", "true")
    .class("relative hidden h-5 md:block")
    .children(
      h.span
        .attr("data-slot", "span-bar")
        .class(
          "absolute top-1.5 h-2 min-w-0.5 rounded-[2px]",
          span.status === "error"
            ? "bg-destructive"
            : aiCallOf(span)?.kind === "model"
              ? "bg-foreground/80"
              : "bg-foreground/40",
        )
        .style({
          // An instant at the very end still shows.
          left: `min(${percent(span.startMs - window.startMs, window.durationMs)}, calc(100% - 2px))`,
          width: percent(span.durationMs, window.durationMs),
        }),
    );

const chipOf = (span: RunSpan): string | null => {
  const call = aiCallOf(span);
  if (call === null) return null;
  return call.kind === "model" ? (call.model ?? "model") : call.kind;
};

const detailId = (key: string): string => `span-${key.replace(":", "-")}`;

const Row = (h: H, row: SpanRow<RunSpan>, window: SpanWindow, open: boolean) => {
  const { span, depth, key } = row;
  const chip = chipOf(span);
  return h.button
    .attrs({
      type: "button",
      "aria-expanded": open ? "true" : "false",
      "aria-controls": open ? detailId(key) : undefined,
      "data-span-status": span.status,
      title: span.name,
    })
    .class(
      rowGridClass,
      "w-full px-3 py-0.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      open && "bg-white/[0.05]",
    )
    .on("click", RunMessage.ToggledSpan({ key }))
    .children(
      h.span
        .class("flex min-w-0 items-center gap-1.5")
        .style({ paddingLeft: `${Math.min(depth, MAX_INDENT) * 0.875}rem` })
        .children(
          Icon(h, ChevronRightIcon, {
            class: cn("size-3 shrink-0 text-faint transition-transform", open && "rotate-90"),
          }),
          h.span
            .class(
              "truncate font-mono text-[12.5px]",
              span.status === "error" ? "text-destructive" : "text-foreground",
            )
            .children(span.name),
          span.status === "error" && h.span.class("sr-only").children("failed"),
          chip !== null && h.span.class(codeChipClass, "shrink-0").children(chip),
        ),
      Bar(h, span, window),
      h.span
        .class("text-right font-mono text-[11px] text-muted-foreground tabular-nums")
        .children(formatSpanDuration(span.durationMs)),
    );
};

const Block = (h: H, label: string, text: string, tone: "plain" | "error" = "plain") =>
  h.div
    .class("flex min-w-0 flex-col gap-1")
    .children(
      h.h4.class("text-xs text-muted-foreground").children(label),
      h.pre
        .class(
          "max-h-72 overflow-auto rounded-sm border border-border bg-background px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]",
          tone === "error" ? "text-destructive" : "text-foreground",
        )
        .children(text),
    );

const Pairs = (h: H, label: string, pairs: ReadonlyArray<readonly [string, string]>) =>
  h.div
    .class("flex min-w-0 flex-col gap-1")
    .children(
      h.h4.class("text-xs text-muted-foreground").children(label),
      h.dl
        .class(
          "grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-0.5 font-mono text-xs leading-5",
        )
        .children(
          pairs.flatMap(([name, value], index) => [
            h.dt
              .key(`name-${index}`)
              .class("truncate text-muted-foreground")
              .attr("title", name)
              .children(name),
            h.dd
              .key(`value-${index}`)
              .class("text-foreground [overflow-wrap:anywhere]")
              .children(value),
          ]),
        ),
    );

/** The text of an exception event, or its attributes. */
const eventText = ({ name, attributes }: RunSpan["events"][number]): string => {
  const stack = attributes["exception.stacktrace"] ?? attributes["exception.message"];
  if (typeof stack === "string") return stack;
  return Object.keys(attributes).length === 0 ? name : `${name}  ${JSON.stringify(attributes)}`;
};

const Detail = (h: H, { span, key }: SpanRow<RunSpan>, window: SpanWindow) => {
  const { input, output, attributes } = spanContent(span);
  const call = aiCallOf(span);
  return h.div
    .attrs({ id: detailId(key), role: "group", "aria-label": `Details of ${span.name}` })
    .class("flex flex-col gap-3 border-y border-border bg-card px-4 py-3 md:px-8")
    .children(
      Pairs(h, "Span", [
        ["started", `+${formatSpanDuration(span.startMs - window.startMs)}`],
        ["duration", formatSpanDuration(span.durationMs)],
        ["kind", span.kind],
        ...(call?.kind === "model" && call.inputTokens + call.outputTokens > 0
          ? [["tokens", `${call.inputTokens} in, ${call.outputTokens} out`] as const]
          : []),
        ["span id", span.spanId],
        ["trace id", span.traceId],
      ]),
      span.status === "error" && Block(h, "Error", span.statusMessage ?? "failed", "error"),
      input !== null && Block(h, "Input", input),
      output !== null && Block(h, "Output", output),
      attributes.length > 0 && Pairs(h, "Attributes", attributes),
      span.events.length > 0 &&
        Block(
          h,
          "Events",
          span.events
            .map((event) => {
              const at = formatSpanDuration(Math.max(0, event.timeMs - span.startMs));
              return `+${at}  ${eventText(event)}`;
            })
            .join("\n"),
        ),
    );
};

const Attempt = (
  h: H,
  options: {
    readonly attempt: number;
    readonly titled: boolean;
    readonly spans: ReadonlyArray<RunSpan>;
    readonly openSpan: string | null;
  },
) => {
  const window = spanWindow(options.spans);
  const rows = spanRows(options.spans);
  return h.div.key(`attempt-${options.attempt}`).children(
    options.titled &&
      h.h3
        .class("border-b border-border px-3 py-1.5 text-xs text-muted-foreground")
        .children(`Attempt ${options.attempt}`),
    Axis(h, window),
    h.ul
      .attr("aria-label", options.titled ? `Spans of attempt ${options.attempt}` : "Spans")
      .class("py-1")
      .children(
        rows
          .slice(0, MAX_TRACE_ROWS)
          .map((row) =>
            h.li
              .key(row.key)
              .children(
                Row(h, row, window, options.openSpan === row.key),
                options.openSpan === row.key && Detail(h, row, window),
              ),
          ),
      ),
    rows.length > MAX_TRACE_ROWS &&
      h.p
        .class("border-t border-border px-3 py-2 text-xs text-muted-foreground")
        .children(
          `The first ${MAX_TRACE_ROWS} of ${rows.length} spans. "auto runs trace" prints them all.`,
        ),
  );
};

export const TraceWell = (h: H, spans: ReadonlyArray<RunSpan>, openSpan: string | null) => {
  const attempts = spansByAttempt(spans);
  return h.section
    .attr("aria-label", "Trace")
    .class(wellClass)
    .children(
      h.div
        .class(wellHeaderClass)
        .children(
          h.h2
            .class(wellTitleClass)
            .children(Icon(h, ActivityIcon, { class: "size-3.5 text-muted-foreground" }), "Trace"),
          h.span
            .class("truncate font-mono text-[11px] text-faint tabular-nums")
            .children(traceSummary(spans)),
        ),
      h.div
        .class("max-h-[70vh] overflow-auto")
        .children(
          attempts.map((each) => Attempt(h, { ...each, titled: attempts.length > 1, openSpan })),
        ),
    );
};
