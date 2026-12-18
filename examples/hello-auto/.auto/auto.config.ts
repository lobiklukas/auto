import { defineConfig } from "@auto/sdk";

export default defineConfig({
  runtime: "container",
  run: "bun run .auto/workflow.ts",
  timeout: "30s",
});
