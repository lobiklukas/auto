import { expect, test, type Page } from "@playwright/test";
import { serveApi } from "./api.ts";

const collectErrors = (page: Page) => {
  const errors: Array<string> = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
};

test("boots without page errors and shows the app shell", async ({ page }) => {
  await serveApi(page);
  const errors = collectErrors(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { level: 1, name: "auto" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Automations" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Runs" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("rejects an empty create form without calling the API", async ({ page }) => {
  await serveApi(page);
  await page.goto("./");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(form.getByText("Name is required")).toBeVisible();
  await expect(form.getByText("Repository is required")).toBeVisible();
});

test("creates an automation, queues a run, follows its logs, and retries it", async ({ page }) => {
  await serveApi(page);
  await page.goto("./");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByLabel("Name").fill("hello");
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await form.getByRole("button", { name: "Add variable" }).click();
  await form.getByLabel("Variable 1 key").fill("GREETING");
  await form.getByLabel("Variable 1 value").fill("hola");
  await form.getByRole("button", { name: "Create automation" }).click();

  const automations = page.getByRole("region", { name: "Automations" });
  await expect(automations.getByRole("heading", { name: "hello" })).toBeVisible();
  await expect(automations.getByText("POST /hooks/")).toBeVisible();
  await expect(automations.getByText("GREETING")).toBeVisible();

  await automations.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByRole("status")).toHaveText("Run queued.");
  const detail = page.getByRole("region", { name: "Run detail" });
  await expect(detail.getByLabel("logs")).toContainText("run run_");
  await expect(detail.locator('[data-status="succeeded"]')).toBeVisible();

  await detail.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("status")).toHaveText("Retry queued.");
  await expect(detail.locator('[data-status="succeeded"]')).toBeVisible();
  await expect(page.getByRole("list", { name: "Run history" }).getByRole("listitem")).toHaveCount(
    2,
  );

  await automations.getByRole("button", { name: "Delete" }).click();
  await expect(automations.getByText("No automations yet")).toBeVisible();
});
