import { defineConfig, devices } from "@playwright/test";

const isCi = Boolean(process.env.CI);
const host = "127.0.0.1";
const port = 4319;
const url = `http://${host}:${port}/`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: isCi,
  retries: 0,
  reporter: isCi ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: url, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: {
    command: `bunx vite build --outDir dist/e2e --emptyOutDir --logLevel warn && bunx vite preview --outDir dist/e2e --host ${host} --port ${port} --strictPort`,
    url,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
  },
});
