import { defineConfig } from "@auto/sdk";

/** The `.auto` workflow again, run in a container of the Bun image instead of a host process. */
export default defineConfig({
  runtime: "container",
  image: "oven/bun:1.4.5",
  run: "bun run .auto/workflow.ts",
  timeout: "2m",
});
