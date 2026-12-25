import { defineConfig } from "@auto/sdk";

/** The `.auto` workflow again, run in a GKE Sandbox pod of the Bun image (see deploy/gke/README.md). */
export default defineConfig({
  runtime: "sandbox",
  image: "oven/bun:1.4.5",
  resources: { cpus: 0.5, memory: "512m" },
  run: "bun run .auto/workflow.ts",
  timeout: "2m",
});
