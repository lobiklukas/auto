import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./src/ui/", import.meta.url)),
      "@auto/sdk": fileURLToPath(new URL("./packages/sdk/src/index.ts", import.meta.url)),
    },
    dedupe: ["effect"],
  },
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts", "packages/sdk/src/**/*.test.ts"],
    environment: "node",
  },
});
