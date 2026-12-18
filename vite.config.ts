import { fileURLToPath } from "node:url";
import { DevToolsVite } from "@effect/ui-devtools/node";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [DevToolsVite.plugin(), tailwindcss()],
  optimizeDeps: { entries: ["src/ui/entry.ts"], include: ["effect", "effect/http"] },
  resolve: {
    alias: { "@/": fileURLToPath(new URL("./src/ui/", import.meta.url)) },
    dedupe: ["effect"],
  },
  server: { watch: { ignored: ["**/.alchemy/**", "**/repos/**", "**/.auto-state/**"] } },
});
