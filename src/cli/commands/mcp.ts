/** `auto mcp`: serves the auto API as a Model Context Protocol server over stdio. */
import { Effect } from "effect";
import { Command } from "effect/cli";
import { withAutoClient } from "../connection.ts";
import { serveMcp } from "../mcp.ts";

export const mcp = Command.make(
  "mcp",
  {},
  Effect.fn("cli.mcp")(function* () {
    yield* serveMcp();
  }),
).pipe(
  Command.withDescription("Serve the auto API as an MCP server over stdio (for coding agents)"),
  withAutoClient,
);
