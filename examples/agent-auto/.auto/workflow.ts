/**
 * A small agent, to see a trace in auto: an Effect AI chat calls tools until it
 * has an answer. The tools are real (they read this example's `docs/`), the
 * model is scripted (`scriptedModel.ts`). `runWorkflow()` records every span
 * Effect makes; the agent and tool spans only add OpenTelemetry's `gen_ai.*`
 * attributes, which auto shows as agent, model and tool calls.
 */
import { runWorkflow, stepEffect, WorkflowContext } from "@auto/sdk";
import { Effect, Schema } from "effect";
import { Chat, Tool, Toolkit } from "effect/ai";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { scriptedModel } from "./scriptedModel.ts";

const DOCS = "docs";
const AGENT = "docs-agent";

const ToolError = Schema.Struct({ message: Schema.String });

const ListDocs = Tool.make("list_docs", {
  description: "List the documents",
  parameters: Schema.Struct({}),
  success: Schema.Array(Schema.String),
  failure: ToolError,
  failureMode: "return",
});

const ReadDoc = Tool.make("read_doc", {
  description: "Read one document",
  parameters: Schema.Struct({ file: Schema.String }),
  success: Schema.String,
  failure: ToolError,
  // The model sees a failed call and can go on.
  failureMode: "return",
});

const CountWords = Tool.make("count_words", {
  description: "Count the words of a text",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.Int,
});

/** One tool call as a span, with what went in and what came out. */
const toolCall = <A, E, R>(name: string, args: unknown, run: Effect.Effect<A, E, R>) =>
  run.pipe(
    Effect.tap((result) =>
      Effect.annotateCurrentSpan("gen_ai.tool.call.result", JSON.stringify(result)),
    ),
    Effect.withSpan(`execute_tool ${name}`, {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": name,
        "gen_ai.tool.call.arguments": JSON.stringify(args),
      },
    }),
  );

const reading = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({
    try: read,
    catch: (error) => ({ message: error instanceof Error ? error.message : String(error) }),
  });

const Tools = Toolkit.make(ListDocs, ReadDoc, CountWords);

const ToolsLive = Tools.toLayer({
  list_docs: () =>
    toolCall(
      "list_docs",
      {},
      reading(async () => (await readdir(DOCS)).sort()),
    ),
  read_doc: ({ file }) =>
    toolCall(
      "read_doc",
      { file },
      // Only a name: a document never leads out of the folder.
      reading(() => readFile(join(DOCS, basename(file)), "utf8")),
    ),
  count_words: ({ text }) =>
    toolCall(
      "count_words",
      { text },
      Effect.sync(() => text.split(/\s+/).filter(Boolean).length),
    ),
});

const Model = scriptedModel([
  {
    think: "250 millis",
    say: "I'll look at the docs first.",
    call: [{ tool: "list_docs", params: {} }],
  },
  {
    think: "400 millis",
    call: [
      { tool: "read_doc", params: { file: "deploy.md" } },
      { tool: "read_doc", params: { file: "rollback.md" } },
      { tool: "read_doc", params: { file: "oncall.md" } },
    ],
  },
  {
    think: "300 millis",
    say: "There is no on-call page. I'll check that the summary is short.",
    call: [
      {
        tool: "count_words",
        params: { text: "Merge to main to deploy; redeploy the previous tag to roll back." },
      },
    ],
  },
  {
    think: "350 millis",
    say: "Merge to main to deploy; redeploy the previous tag to roll back. An on-call page is missing.",
  },
]);

const MAX_TURNS = 10;

const answer = Effect.fn(`invoke_agent ${AGENT}`, {
  attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": AGENT },
})(function* (question: string) {
  const chat = yield* Chat.fromPrompt([
    { role: "system", content: "Answer from the documents. Use the tools." },
    { role: "user", content: question },
  ]);
  const toolkit = yield* Tools;
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const reply = yield* chat.generateText({ prompt: [], toolkit });
    for (const { name } of reply.toolCalls) yield* Effect.log(`turn ${turn}: ${name}`);
    if (reply.toolCalls.length === 0) return { answer: reply.text, turns: turn };
  }
  return yield* Effect.die(new Error(`no answer after ${MAX_TURNS} turns`));
});

const Answer = Schema.Struct({ answer: Schema.String, turns: Schema.Int });

const questionOf = (event: unknown): string =>
  typeof event === "object" &&
  event !== null &&
  "question" in event &&
  typeof event.question === "string"
    ? event.question
    : "How do we deploy and roll back?";

const program = Effect.gen(function* () {
  const { event } = yield* WorkflowContext;
  const result = yield* stepEffect("answer", Answer, answer(questionOf(event)));
  yield* Effect.log(result.answer);
  return result;
}).pipe(Effect.provide([Model, ToolsLive]));

await runWorkflow(program);
