/**
 * The same idea without Effect: a plain Node or Bun program whose agent loop is
 * traced with `trace()` from `@auto/sdk`. A nested `trace()` is a child of the one
 * it is called in, and a throw is the span's error. The model is scripted.
 */
import { step, trace } from "@auto/sdk";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type ToolCall = { readonly tool: string; readonly args: { readonly file?: string } };
type Reply = { readonly text: string; readonly calls: ReadonlyArray<ToolCall> };

const AGENT = "docs-agent";
const MODEL = "scripted-1";

const script: ReadonlyArray<Reply> = [
  { text: "I'll look at the docs first.", calls: [{ tool: "list_docs", args: {} }] },
  {
    text: "",
    calls: [
      { tool: "read_doc", args: { file: "deploy.md" } },
      { tool: "read_doc", args: { file: "oncall.md" } },
    ],
  },
  { text: "Merge to main to deploy. An on-call page is missing.", calls: [] },
];

const tools: Readonly<Record<string, (args: ToolCall["args"]) => Promise<unknown>>> = {
  list_docs: () => readdir("docs"),
  read_doc: ({ file = "" }) => readFile(join("docs", basename(file)), "utf8"),
};

/** Where a real workflow calls its model's API. */
const chat = (turn: number, history: ReadonlyArray<string>) =>
  trace(
    `chat ${MODEL}`,
    {
      kind: "client",
      attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": MODEL },
    },
    async (span) => {
      await sleep(200);
      const reply = script[turn] ?? { text: "(the script is over)", calls: [] };
      span.setAttributes({
        "gen_ai.usage.input_tokens": Math.ceil(history.join("").length / 4),
        "gen_ai.usage.output_tokens": Math.ceil(JSON.stringify(reply).length / 4),
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", parts: [{ type: "text", content: reply.text }] },
        ]),
      });
      return reply;
    },
  );

const callTool = ({ tool, args }: ToolCall) =>
  trace(
    `execute_tool ${tool}`,
    {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": tool,
        "gen_ai.tool.call.arguments": JSON.stringify(args),
      },
    },
    async (span) => {
      const run = tools[tool];
      if (run === undefined) throw new Error(`no tool ${tool}`);
      const result = await run(args);
      span.setAttributes({ "gen_ai.tool.call.result": JSON.stringify(result) });
      return result;
    },
    // The model sees a failed call and goes on; the span keeps the error.
  ).catch((error: unknown) => ({ error: String(error) }));

const answer = (question: string) =>
  trace(
    `invoke_agent ${AGENT}`,
    { attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": AGENT } },
    async () => {
      const history = [question];
      for (let turn = 0; turn < 10; turn++) {
        const reply = await chat(turn, history);
        if (reply.calls.length === 0) return reply.text;
        const results = await Promise.all(reply.calls.map(callTool));
        history.push(JSON.stringify(reply), JSON.stringify(results));
      }
      throw new Error("no answer after 10 turns");
    },
  );

const result = await step("answer", () => answer("How do we deploy?"));
console.log(result);
await writeFile(join(process.env.AUTO_STATE_DIR ?? ".", "result.json"), JSON.stringify(result));
