import { defineConfig } from "@auto/sdk";

/**
 * A workflow that drives Docker: it starts a compose project through the
 * host's socket (`docker: true`) and leaves it running; auto removes it, its
 * volumes and its network when the run ends.
 */
export default defineConfig({
  runtime: "container",
  image: "docker:29-cli",
  docker: true,
  run: "sh .auto/workflow.sh",
  timeout: "5m",
});
