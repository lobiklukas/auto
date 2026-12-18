import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { collectErrors, expectAccessible } from "./support.ts";

test("boots without page errors, and every page passes axe", async ({ page }) => {
  await serveApi(page);
  const errors = collectErrors(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { level: 1, name: "auto" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Automations" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Runs" })).toBeVisible();
  await expect(page.getByText("No automations yet")).toBeVisible();
  await expectAccessible(page);

  const nav = page.getByRole("navigation", { name: "Main" });
  await page.getByRole("link", { name: "New automation" }).click();
  await expect(page.getByRole("form", { name: "Create automation" })).toBeVisible();
  await expect(page).toHaveTitle("New automation · auto");
  await expectAccessible(page);
  await page.getByRole("radio", { name: "Sentry issue webhooks" }).check();
  await expect(page.getByRole("group", { name: "Sentry filters" })).toBeVisible();
  await expectAccessible(page);

  await nav.getByRole("link", { name: "Secrets" }).click();
  await expect(page.getByText("No secrets yet")).toBeVisible();
  await expectAccessible(page);

  await nav.getByRole("link", { name: "Deliveries" }).click();
  await expect(page.getByRole("region", { name: "Delivery detail" })).toBeVisible();
  await expect(page.getByText("No deliveries yet")).toBeVisible();
  await expectAccessible(page);

  await page.goto("./nowhere");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("creates an automation, queues a run, follows its logs, and retries it", async ({ page }) => {
  await serveApi(page);
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(form.getByText("Name is required")).toBeVisible();
  await expect(form.getByText("Repository is required")).toBeVisible();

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

  await automations.getByRole("button", { name: "Copy webhook URL of hello" }).click();
  await expect(page.getByRole("status")).toContainText("http://127.0.0.1:4319/hooks/aut_");

  await automations.getByRole("button", { name: "Run now: hello" }).click();
  const runNow = automations.getByRole("form", { name: "Run hello now" });
  await expect(runNow.getByLabel("Event (JSON)")).toHaveValue("{}");
  await expectAccessible(page);
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expect(page.getByRole("status")).toHaveText("Run queued.");
  await expect(page).toHaveURL(/\?run=run_/);
  const detail = page.getByRole("region", { name: "Run detail" });
  await expect(detail.getByLabel("logs")).toContainText("run run_");
  await expect(detail.locator('[data-status="succeeded"]')).toBeVisible();

  await detail.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("status")).toHaveText("Retry queued.");
  await expect(detail.locator('[data-status="succeeded"]')).toBeVisible();
  await expect(page.getByRole("list", { name: "Run history" }).getByRole("listitem")).toHaveCount(
    2,
  );

  await automations.getByRole("button", { name: "Delete hello" }).click();
  await automations.getByRole("button", { name: "Confirm delete hello" }).click();
  await expect(page.getByRole("status")).toHaveText("Deleted hello.");
  await expect(automations.getByText("No automations yet")).toBeVisible();
});
