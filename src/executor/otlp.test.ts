import { describe, expect, it } from "@effect/vitest";
import { MAX_SPAN_JSON_CHARS, MAX_SPAN_TEXT_CHARS, spansOfLine, traceNeedles } from "./otlp.ts";

const base = {
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  startTimeUnixNano: "1767225600000125999",
  endTimeUnixNano: "1767225600002625999",
};

const lineOf = (...spans: ReadonlyArray<object>): string =>
  JSON.stringify({ resourceSpans: [{ resource: {}, scopeSpans: [{ scope: {}, spans }] }] });

const read = (span: object, secrets: ReadonlyArray<string> = []) =>
  spansOfLine(lineOf({ ...base, ...span }), traceNeedles(secrets))?.[0];

describe("spansOfLine", () => {
  it("reads a span with every kind of attribute value", () => {
    const span = read({
      parentSpanId: "00f067aa0ba902b7",
      name: "call",
      kind: 3,
      status: { code: 2, message: "boom" },
      attributes: [
        { key: "text", value: { stringValue: "a" } },
        { key: "yes", value: { boolValue: false } },
        { key: "int", value: { intValue: "42" } },
        { key: "big", value: { intValue: "9007199254740993" } },
        { key: "double", value: { doubleValue: 0.5 } },
        { key: "nan", value: { doubleValue: "NaN" } },
        { key: "list", value: { arrayValue: { values: [{ intValue: 1 }, {}] } } },
        {
          key: "map",
          value: { kvlistValue: { values: [{ key: "k", value: { stringValue: "v" } }] } },
        },
        { key: "none" },
      ],
      events: [
        { name: "log", timeUnixNano: "1767225600001000000", attributes: [], droppedCount: 0 },
      ],
    });
    expect(span).toEqual({
      traceId: base.traceId,
      spanId: base.spanId,
      parentSpanId: "00f067aa0ba902b7",
      name: "call",
      kind: "client",
      startMs: 1_767_225_600_000.125,
      durationMs: 2.5,
      status: "error",
      statusMessage: "boom",
      attributes: {
        text: "a",
        yes: false,
        int: 42,
        big: "9007199254740993",
        double: 0.5,
        nan: "NaN",
        list: [1, null],
        map: { k: "v" },
        none: null,
      },
      events: [{ name: "log", timeMs: 1_767_225_600_001, attributes: {} }],
    });
  });

  it("takes what other exporters write: no optional field, an empty parent, enum names", () => {
    expect(read({})).toMatchObject({
      parentSpanId: null,
      name: "",
      kind: "internal",
      status: "unset",
      statusMessage: null,
    });
    expect(
      read({ parentSpanId: "", kind: "SPAN_KIND_SERVER", status: { code: "STATUS_CODE_OK" } }),
    ).toMatchObject({ parentSpanId: null, kind: "server", status: "ok" });
    // A clock set back: never a negative duration.
    expect(read({ endTimeUnixNano: "1" })?.durationMs).toBe(0);
    // The other spans of the line stay.
    expect(spansOfLine(lineOf({ ...base, startTimeUnixNano: "soon" }, base), [])).toHaveLength(1);
  });

  it("refuses a line that is not OTLP/JSON traces", () => {
    for (const line of ["nonsense", "[]", '{"resourceLogs":[]}', lineOf({ name: "no ids" })]) {
      expect(spansOfLine(line, [])).toBeUndefined();
    }
  });

  it("masks secrets everywhere, also escaped inside a JSON string and as a number", () => {
    const secret = 'pa"ss\nline2';
    const text = JSON.stringify(
      read(
        {
          name: `call ${secret}`,
          status: { code: 2, message: `refused ${secret}` },
          attributes: [
            { key: `key ${secret}`, value: { stringValue: secret } },
            { key: "args", value: { stringValue: JSON.stringify({ token: secret }) } },
            { key: "pin", value: { intValue: "98765" } },
          ],
          events: [{ name: secret, attributes: [{ key: "e", value: { stringValue: secret } }] }],
        },
        [secret, "98765"],
      ),
    );
    expect(text).toContain("***");
    expect(text).not.toMatch(/pa\\+"ss|line2|98765/);
  });

  it("cuts long text, and drops the attributes of a span that is still too large", () => {
    const long = { stringValue: "x".repeat(MAX_SPAN_TEXT_CHARS + 1) };
    const cut = read({ attributes: [{ key: "text", value: long }] })?.attributes["text"];
    expect(cut).toBe(`${"x".repeat(MAX_SPAN_TEXT_CHARS)}…`);

    const count = Math.ceil(MAX_SPAN_JSON_CHARS / MAX_SPAN_TEXT_CHARS);
    const attributes = Array.from({ length: count }, (_, n) => ({ key: `k${n}`, value: long }));
    expect(read({ name: "large", attributes })).toMatchObject({
      name: "large",
      attributes: { "auto.truncated": true },
      events: [],
    });
  });
});
