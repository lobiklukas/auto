import { defineConfig } from "@auto/sdk";

export default defineConfig({
  runtime: "process",
  run: "bun run .auto/workflow.ts",
  timeout: "60s",
});
