/**
 * What went into a span and what came out, as text to read: an agent's
 * messages and a tool's arguments and result, taken out of the attributes that
 * carry them as JSON (OpenTelemetry's `gen_ai.*`, the Vercel AI SDK's
 * `ai.toolCall.*`). Every other attribute stays in the attribute list.
 */
import { Option, Schema } from "effect";
import { formatJson } from "@/lib/format";
import type { Span } from "../../../domain/Span.ts";

const INPUT_KEYS = ["gen_ai.input.messages", "gen_ai.tool.call.arguments", "ai.toolCall.args"];
const OUTPUT_KEYS = ["gen_ai.output.messages", "gen_ai.tool.call.result", "ai.toolCall.result"];

const Part = Schema.Struct({
  type: Schema.String,
  content: Schema.optional(Schema.Unknown),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Unknown),
  response: Schema.optional(Schema.Unknown),
  result: Schema.optional(Schema.Unknown),
});
const Messages = Schema.NonEmptyArray(
  Schema.Struct({ role: Schema.String, parts: Schema.Array(Part) }),
);
const decodeMessages = Schema.decodeUnknownOption(Messages);
const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const textOf = (value: unknown): string => (typeof value === "string" ? value : formatJson(value));

const partText = (part: typeof Part.Type): string => {
  switch (part.type) {
    case "tool_call":
      return `→ ${part.name ?? "tool"}(${JSON.stringify(part.arguments ?? {})})`;
    case "tool_call_response":
      return `← ${textOf(part.response ?? part.result ?? part.content ?? null)}`;
    case "text":
      return textOf(part.content ?? "");
    default:
      return `[${part.type}] ${textOf(part.content ?? "")}`;
  }
};

/** A message list as `role:` paragraphs, other JSON pretty-printed, anything else as it is. */
export const readableValue = (value: unknown): string => {
  const parsed =
    typeof value === "string" ? Option.getOrElse(parseJson(value), () => value) : value;
  return Option.match(decodeMessages(parsed), {
    onNone: () => textOf(parsed),
    onSome: (messages) =>
      messages.map(({ role, parts }) => `${role}:\n${parts.map(partText).join("\n")}`).join("\n\n"),
  });
};

const firstOf = (span: Span, keys: ReadonlyArray<string>): string | null => {
  const key = keys.find((each) => span.attributes[each] !== undefined);
  return key === undefined ? null : readableValue(span.attributes[key]);
};

export type SpanContent = {
  readonly input: string | null;
  readonly output: string | null;
  /** The attributes `input` and `output` do not show, by name. */
  readonly attributes: ReadonlyArray<readonly [name: string, value: string]>;
};

export const spanContent = (span: Span): SpanContent => {
  const input = firstOf(span, INPUT_KEYS);
  const output = firstOf(span, OUTPUT_KEYS);
  return {
    input,
    output,
    attributes: Object.entries(span.attributes)
      .filter(([name]) => !INPUT_KEYS.includes(name) && !OUTPUT_KEYS.includes(name))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)]),
  };
};
