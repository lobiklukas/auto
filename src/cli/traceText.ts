/** A trace as a terminal shows it: a summary, then one line per span, indented under its parent. */
import type { RunSpan, Span } from "../domain/Span.ts";
import {
  aiCallOf,
  formatSpanDuration,
  spanRows,
  spansByAttempt,
  spanWindow,
  traceSummary,
} from "../domain/spanTree.ts";

const BAR_WIDTH = 24;

/** Where the span ran within the trace: `··▇▇▇···`. */
const barOf = (span: Span, window: { readonly startMs: number; readonly durationMs: number }) => {
  const scale = window.durationMs === 0 ? 0 : BAR_WIDTH / window.durationMs;
  const start = Math.min(BAR_WIDTH - 1, Math.floor((span.startMs - window.startMs) * scale));
  const width = Math.min(BAR_WIDTH - start, Math.max(1, Math.round(span.durationMs * scale)));
  return `${"·".repeat(start)}${"▇".repeat(width)}${"·".repeat(BAR_WIDTH - start - width)}`;
};

const noteOf = (span: Span): string => {
  const call = aiCallOf(span);
  const tokens =
    call?.kind === "model" && call.inputTokens + call.outputTokens > 0
      ? `  ${call.inputTokens}→${call.outputTokens} tokens`
      : "";
  return span.status === "error"
    ? `${tokens}  ERROR ${span.statusMessage ?? ""}`.trimEnd()
    : tokens;
};

export const traceText = (spans: ReadonlyArray<Span>): string => {
  if (spans.length === 0) return "(no trace)";
  const window = spanWindow(spans);
  const lines = spanRows(spans).map(({ span, depth }) => ({
    label: `${"  ".repeat(depth)}${span.name}`,
    duration: formatSpanDuration(span.durationMs),
    span,
  }));
  const labelWidth = Math.max(...lines.map(({ label }) => label.length));
  const durationWidth = Math.max(...lines.map(({ duration }) => duration.length));
  return [
    `${traceSummary(spans)} · ${formatSpanDuration(window.durationMs)}`,
    ...lines.map(
      ({ label, duration, span }) =>
        `${label.padEnd(labelWidth)}  ${duration.padStart(durationWidth)}  ${barOf(span, window)}${noteOf(span)}`,
    ),
  ].join("\n");
};

/** A run's trace, attempt by attempt when more than one recorded spans. */
export const runTraceText = (spans: ReadonlyArray<RunSpan>): string => {
  const attempts = spansByAttempt(spans);
  return attempts.length <= 1
    ? traceText(spans)
    : attempts.map((each) => `attempt ${each.attempt}: ${traceText(each.spans)}`).join("\n\n");
};
