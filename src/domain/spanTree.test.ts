import { describe, expect, it } from "@effect/vitest";
import {
  aiCallOf,
  aiTotals,
  formatSpanDuration,
  spanRows,
  spansByAttempt,
  spanWindow,
  traceSummary,
} from "./spanTree.ts";
import { testSpan } from "./testing.ts";

const shape = (spans: Parameters<typeof spanRows>[0]) =>
  spanRows(spans).map(({ span, depth }) => `${"-".repeat(depth)}${span.spanId}`);

describe("spanRows", () => {
  it("puts each parent before its children, siblings by start time", () => {
    expect(
      shape([
        testSpan(1, "late", { parentSpanId: "root", startMs: 50 }),
        testSpan(2, "leaf", { parentSpanId: "early", startMs: 20 }),
        testSpan(3, "early", { parentSpanId: "root", startMs: 10 }),
        testSpan(4, "root"),
      ]),
    ).toEqual(["root", "-early", "--leaf", "-late"]);
  });

  it("shows every span once when a parent is missing, in another trace, or in a cycle", () => {
    expect(
      shape([
        testSpan(1, "orphan", { parentSpanId: "running" }),
        testSpan(2, "a", { parentSpanId: "b", startMs: 1 }),
        testSpan(3, "b", { parentSpanId: "a", startMs: 2 }),
        testSpan(4, "self", { parentSpanId: "self", startMs: 3 }),
        testSpan(5, "stranger", { parentSpanId: "orphan", traceId: "trace-2", startMs: 4 }),
      ]),
    ).toEqual(["orphan", "stranger", "a", "-b", "self"]);
  });

  it("survives a trace deeper than the call stack", () => {
    const deep = Array.from({ length: 20_000 }, (_, n) =>
      testSpan(n + 1, `s${n}`, { parentSpanId: n === 0 ? null : `s${n - 1}`, startMs: n }),
    );
    expect(spanRows(deep).at(-1)?.depth).toBe(19_999);
  });
});

describe("spanWindow", () => {
  it("covers every span, not only the roots", () => {
    const spans = [
      testSpan(1, "root", { startMs: 10, durationMs: 20 }),
      testSpan(2, "detached", { startMs: 25, durationMs: 30 }),
    ];
    expect(spanWindow(spans)).toEqual({ startMs: spans[0]?.startMs, durationMs: 45 });
    expect(spanWindow([])).toEqual({ startMs: 0, durationMs: 0 });
  });
});

describe("AI calls", () => {
  const agent = testSpan(1, "agent", {
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "triage",
      "gen_ai.usage.input_tokens": 100,
    },
  });
  // Effect notes a called tool's name on the model's span as well.
  const model = testSpan(2, "model", {
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt",
      "gen_ai.tool.name": "read",
      "gen_ai.usage.input_tokens": 100,
      "gen_ai.usage.output_tokens": 7,
    },
  });
  const tool = testSpan(3, "tool", { attributes: { "ai.toolCall.name": "read" } });

  it("tells an agent, a model call and a tool call apart", () => {
    expect([agent, model, tool, testSpan(4, "plain")].map(aiCallOf)).toEqual([
      { kind: "agent", agent: "triage" },
      { kind: "model", model: "gpt", inputTokens: 100, outputTokens: 7 },
      { kind: "tool", tool: "read" },
      null,
    ]);
  });

  it("counts the tokens of model calls once, without the agent's own total", () => {
    expect(aiTotals([agent, model, tool])).toEqual({
      modelCalls: 1,
      toolCalls: 1,
      inputTokens: 100,
      outputTokens: 7,
    });
    expect(traceSummary([agent, model, tool])).toBe(
      "3 spans · 1 model call · 1 tool call · 100 tokens in, 7 out",
    );
    expect(traceSummary([testSpan(1, "plain")])).toBe("1 span");
  });
});

it("groups the spans of each attempt, oldest first", () => {
  const spans = [
    testSpan(1, "a", { attempt: 2 }),
    testSpan(2, "b", { attempt: 1 }),
    testSpan(3, "c", { attempt: 2 }),
  ];
  expect(
    spansByAttempt(spans).map((each) => [each.attempt, each.spans.map((span) => span.spanId)]),
  ).toEqual([
    [1, ["b"]],
    [2, ["a", "c"]],
  ]);
});

it("formats durations from microseconds to minutes", () => {
  expect([0, 0.0125, 3.44, 42.4, 999.4, 1250, 125_400].map(formatSpanDuration)).toEqual([
    "0 µs",
    "13 µs",
    "3.4 ms",
    "42 ms",
    "999 ms",
    "1.25 s",
    "2 m 5 s",
  ]);
});
