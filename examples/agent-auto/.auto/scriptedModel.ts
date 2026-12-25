/**
 * A `LanguageModel` that plays back a script instead of calling a provider, so
 * the agent runs without an API key and always takes the same path. It
 * reports itself on its span as a provider package does (`gen_ai.*`). To use a real
 * model, provide a provider's layer in its place.
 */
import { type Duration, Effect, Layer, Stream } from "effect";
import { LanguageModel, type Response, Telemetry } from "effect/ai";

const MODEL = "scripted-1";

export type Turn = {
  readonly think: Duration.Input;
  readonly say?: string;
  readonly call?: ReadonlyArray<{ readonly tool: string; readonly params: unknown }>;
};

const partsOf = (
  turn: Turn,
  index: number,
  usage: { readonly inputTokens: number; readonly outputTokens: number },
): Array<Response.PartEncoded> => {
  const calls = turn.call ?? [];
  return [
    ...(turn.say === undefined ? [] : [{ type: "text" as const, text: turn.say }]),
    ...calls.map(({ tool, params }, call) => ({
      type: "tool-call" as const,
      id: `call_${index}_${call}`,
      name: tool,
      params,
    })),
    {
      type: "finish",
      reason: calls.length > 0 ? "tool-calls" : "stop",
      usage: {
        inputTokens: { total: usage.inputTokens },
        outputTokens: { total: usage.outputTokens },
      },
    },
  ];
};

/** About four characters a token. */
const tokensOf = (value: unknown): number => Math.ceil(JSON.stringify(value).length / 4);

export const scriptedModel = (script: ReadonlyArray<Turn>) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: ({ prompt, span }) =>
        Effect.gen(function* () {
          // The turn is how often the model has already answered.
          const index = prompt.content.filter(({ role }) => role === "assistant").length;
          const turn = script[index] ?? { think: 0, say: "(the script is over)" };
          yield* Effect.sleep(turn.think);
          const answer = { say: turn.say, call: turn.call };
          const usage = {
            inputTokens: tokensOf(prompt.content),
            outputTokens: tokensOf(answer),
          };
          Telemetry.addGenAIAnnotations(span, {
            provider: { name: "scripted" },
            operation: { name: "chat" },
            request: { model: MODEL },
            response: { finishReasons: [turn.call === undefined ? "stop" : "tool_calls"] },
            usage,
          });
          span.attribute("gen_ai.output.messages", JSON.stringify([messageOf(turn)]));
          return partsOf(turn, index, usage);
        }),
      streamText: () => Stream.die(new Error("the scripted model does not stream")),
    }),
  );

/** The reply as OpenTelemetry's message format records it. */
const messageOf = (turn: Turn) => ({
  role: "assistant",
  parts: [
    ...(turn.say === undefined ? [] : [{ type: "text", content: turn.say }]),
    ...(turn.call ?? []).map(({ tool, params }) => ({
      type: "tool_call",
      name: tool,
      arguments: params,
    })),
  ],
});
