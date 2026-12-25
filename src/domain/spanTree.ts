/** A run's spans as the rows of a waterfall, for the UI and the CLI. */
import type { Span } from "./Span.ts";

export type SpanRow<S extends Span = Span> = {
  /** Unique among the run's spans. */
  readonly key: string;
  readonly span: S;
  /** 0 for a root, or a span whose parent has not been recorded. */
  readonly depth: number;
};

/** The time the spans cover. */
export type SpanWindow = { readonly startMs: number; readonly durationMs: number };

const keyOf = (traceId: string, spanId: string): string => `${traceId}:${spanId}`;

const byStart = (a: Span, b: Span): number => a.startMs - b.startMs || b.durationMs - a.durationMs;

/**
 * Every span once, each parent before its children, siblings by start time. A
 * span whose parent is missing (not ended yet, or never recorded) is a root, as
 * is the first span of a cycle.
 */
export const spanRows = <S extends Span>(spans: ReadonlyArray<S>): ReadonlyArray<SpanRow<S>> => {
  const sorted = [...spans].sort(byStart);
  const known = new Set(sorted.map((span) => keyOf(span.traceId, span.spanId)));
  const children = new Map<string, Array<S>>();
  const roots: Array<S> = [];
  for (const span of sorted) {
    const parent = span.parentSpanId === null ? undefined : keyOf(span.traceId, span.parentSpanId);
    if (parent === undefined || !known.has(parent)) {
      roots.push(span);
      continue;
    }
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [span]);
    else siblings.push(span);
  }

  const rows: Array<SpanRow<S>> = [];
  const seen = new Set<string>();
  // An explicit stack: a trace may nest deeper than the call stack.
  const walk = (root: S) => {
    const stack = [{ span: root, depth: 0 }];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const key = keyOf(next.span.traceId, next.span.spanId);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ key, ...next });
      const depth = next.depth + 1;
      for (const span of (children.get(key) ?? []).toReversed()) stack.push({ span, depth });
    }
  };
  roots.forEach(walk);
  // What is left has only itself for ancestors.
  sorted.forEach(walk);
  return rows;
};

/** From the first span's start to the last one's end. */
export const spanWindow = (spans: ReadonlyArray<Span>): SpanWindow => {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const span of spans) {
    start = Math.min(start, span.startMs);
    end = Math.max(end, span.startMs + span.durationMs);
  }
  return spans.length === 0
    ? { startMs: 0, durationMs: 0 }
    : { startMs: start, durationMs: end - start };
};

const attributeText = (span: Span, ...keys: ReadonlyArray<string>): string | null => {
  for (const key of keys) {
    const value = span.attributes[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
};

const attributeCount = (span: Span, key: string): number => {
  const value = span.attributes[key];
  return typeof value === "number" ? value : 0;
};

/** What a span did for an agent, by OpenTelemetry's `gen_ai.*` attributes. */
export type AiCall =
  | { readonly kind: "agent"; readonly agent: string | null }
  | {
      readonly kind: "model";
      readonly model: string | null;
      readonly inputTokens: number;
      readonly outputTokens: number;
    }
  | { readonly kind: "tool"; readonly tool: string };

/**
 * The agent run, model call or tool call a span records, or null. Tool names of
 * the Vercel AI SDK (`ai.toolCall.*`) count too; its model calls carry
 * `gen_ai.*` themselves.
 */
export const aiCallOf = (span: Span): AiCall | null => {
  const operation = attributeText(span, "gen_ai.operation.name");
  const tool = attributeText(span, "gen_ai.tool.name", "ai.toolCall.name");
  if (operation === "execute_tool" || (operation === null && tool !== null)) {
    return { kind: "tool", tool: tool ?? span.name };
  }
  if (operation === "invoke_agent") {
    return { kind: "agent", agent: attributeText(span, "gen_ai.agent.name") };
  }
  const model = attributeText(span, "gen_ai.request.model", "gen_ai.response.model");
  if (model === null && operation === null) return null;
  return {
    kind: "model",
    model,
    inputTokens: attributeCount(span, "gen_ai.usage.input_tokens"),
    outputTokens: attributeCount(span, "gen_ai.usage.output_tokens"),
  };
};

export type AiTotals = {
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
};

/** Totals over the model and tool calls; an agent's span repeats its calls' tokens, so it is left out. */
export const aiTotals = (spans: ReadonlyArray<Span>): AiTotals => {
  const totals = { modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  for (const span of spans) {
    const call = aiCallOf(span);
    if (call?.kind === "tool") totals.toolCalls += 1;
    if (call?.kind === "model") {
      totals.modelCalls += 1;
      totals.inputTokens += call.inputTokens;
      totals.outputTokens += call.outputTokens;
    }
  }
  return totals;
};

const plural = (count: number, noun: string): string =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

/** `7 spans · 3 model calls · 4 tool calls · 1,234 tokens in, 210 out`; the AI parts only when there are any. */
export const traceSummary = (spans: ReadonlyArray<Span>): string => {
  const { modelCalls, toolCalls, inputTokens, outputTokens } = aiTotals(spans);
  return [
    plural(spans.length, "span"),
    ...(modelCalls > 0 ? [plural(modelCalls, "model call")] : []),
    ...(toolCalls > 0 ? [plural(toolCalls, "tool call")] : []),
    ...(inputTokens + outputTokens > 0
      ? [`${plural(inputTokens, "token")} in, ${outputTokens.toLocaleString("en-US")} out`]
      : []),
  ].join(" · ");
};

/** `12 µs`, `3.4 ms`, `1.25 s` or `2 m 5 s`. */
export const formatSpanDuration = (ms: number): string => {
  if (ms < 1) return `${Math.round(ms * 1000)} µs`;
  if (ms < 1000) return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} m ${seconds % 60} s`;
};

/** The spans of each attempt, oldest first: a resumed run waits out a lease between two of them. */
export const spansByAttempt = <S extends { readonly attempt: number }>(
  spans: ReadonlyArray<S>,
): ReadonlyArray<{ readonly attempt: number; readonly spans: ReadonlyArray<S> }> => {
  const attempts = new Map<number, Array<S>>();
  for (const span of spans) {
    const known = attempts.get(span.attempt);
    if (known === undefined) attempts.set(span.attempt, [span]);
    else known.push(span);
  }
  return [...attempts]
    .map(([attempt, recorded]) => ({ attempt, spans: recorded }))
    .sort((a, b) => a.attempt - b.attempt);
};
