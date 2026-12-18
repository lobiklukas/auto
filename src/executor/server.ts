/**
 * The local executor process: `Command.Dev` starts it beside `alchemy dev`
 * (and the test harness does the same). It accepts one `POST /run` per trigger
 * and answers with the workflow result.
 */
import { Schema } from "effect";
import { ExecutorRequest } from "../domain/Executor.ts";
import { runWorkflow } from "./run.ts";

const port = Number(process.env.PORT ?? 4123);

const server = Bun.serve({
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/run") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "invalid JSON body" }, { status: 400 });
      }
      const decoded = Schema.decodeUnknownOption(ExecutorRequest)(body);
      if (decoded._tag === "None") {
        return Response.json({ error: "invalid executor request" }, { status: 400 });
      }
      const result = await runWorkflow(decoded.value);
      return Response.json(result);
    }
    return Response.json({ error: "not found" }, { status: 404 });
  },
});

console.log(`executor listening on http://localhost:${server.port}`);
