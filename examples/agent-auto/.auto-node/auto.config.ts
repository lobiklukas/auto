import { defineConfig } from "@auto/sdk";

export default defineConfig({
  runtime: "process",
  run: "bun run .auto-node/workflow.ts",
  timeout: "1m",
});
