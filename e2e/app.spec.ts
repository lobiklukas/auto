import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { collectErrors, createAutomation, expectAccessible, expectToast } from "./support.ts";

test("boots without page errors, and every page passes axe", async ({ page }) => {
  await serveApi(page);
  const errors = collectErrors(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Run stats" })).toBeVisible();
  await expect(page.getByText("All clear")).toBeVisible();
  await expectAccessible(page);

  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Automations" }).click();
  await expect(page.getByText("No automations yet")).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: "New automation" }).first().click();
  await expect(page.getByRole("form", { name: "Create automation" })).toBeVisible();
  await expect(page).toHaveTitle("New automation · auto");
  await expectAccessible(page);
  // Every trigger's fields, with the folded parts open.
  await page.getByRole("radio", { name: "Schedule" }).click();
  await expect(page.getByRole("list", { name: "Next runs" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("radio", { name: "Sentry" }).click();
  await page.getByRole("button", { name: "Add filters" }).click();
  await page.getByRole("button", { name: "Change the run settings" }).click();
  await expect(page.getByLabel("Minimum events")).toBeVisible();
  await expect(page.getByLabel("Max attempts")).toBeVisible();
  await expectAccessible(page);

  await nav.getByRole("link", { name: "Runs" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  await expectAccessible(page);

  await nav.getByRole("link", { name: "Secrets" }).click();
  await expect(page.getByText("No secrets yet")).toBeVisible();
  await expectAccessible(page);

  await nav.getByRole("link", { name: "Deliveries" }).click();
  await expect(page.getByText("No deliveries yet")).toBeVisible();
  await expectAccessible(page);

  await page.goto("./nowhere");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("creates an automation, queues a run, follows its logs, retries it, and deletes it", async ({
  page,
}) => {
  await serveApi(page);
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(form.getByText("Name is required")).toBeVisible();
  await expect(form.getByText("Repository is required")).toBeVisible();

  const id = await createAutomation(page, "hello", async (form) => {
    await form.getByRole("button", { name: "Add variable" }).click();
    await form.getByLabel("Variable 1 key").fill("GREETING");
    await form.getByLabel("Variable 1 value").fill("hola");
  });
  await expect(page.getByText(`/hooks/${id}`).first()).toBeVisible();
  await expect(page.getByText("GREETING")).toBeVisible();
  // The sidebar lists it at once.
  await expect(
    page.getByRole("list", { name: "Automation list" }).getByRole("link", { name: "hello" }),
  ).toHaveAttribute("href", `/automations/${id}`);
  await expectAccessible(page);

  await page.getByRole("button", { name: "Copy webhook URL" }).first().click();
  await expectToast(page, `/hooks/${id}`);

  await page.getByRole("button", { name: "Run now: hello" }).click();
  const runNow = page.getByRole("form", { name: "Run hello now" });
  await expect(runNow.getByLabel("Event (JSON)")).toHaveValue("{}");
  await expectAccessible(page);
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expectToast(page, "Run queued");
  await expect(page).toHaveURL(/\/runs\/run_\w+$/);
  const first = page.url();
  await expect(page.getByLabel("logs", { exact: true })).toContainText("run run_");
  await expect(page.locator('main [data-status="succeeded"]').first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Result" })).toBeVisible();
  await expect(page.getByLabel("result", { exact: true })).toContainText('"ok": true');

  const trace = page.getByRole("region", { name: "Trace" });
  await expect(trace).toContainText("3 spans · 1 model call · 1 tool call");
  await expect(trace.getByRole("listitem")).toHaveCount(3);
  await trace.getByRole("button", { name: /execute_tool read_doc/ }).press("Enter");
  await expect(
    trace.getByRole("group", { name: "Details of execute_tool read_doc" }),
  ).toContainText("no such file");
  await expectAccessible(page);

  await page.getByRole("button", { name: "Retry" }).click();
  await expectToast(page, "Retry queued");
  await expect(page).not.toHaveURL(first);
  await expect(page.locator('main [data-status="succeeded"]').first()).toBeVisible();
  await page.goto(`./runs?automation=${id}`);
  await expect(page.getByRole("table", { name: "Runs" }).locator("[data-run-id]")).toHaveCount(2);

  await page.goto("./automations");
  await page.getByRole("button", { name: "More actions for hello" }).click();
  await page.getByRole("menuitem", { name: "Delete hello" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Delete hello?");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Confirm delete hello" }).click();
  await expectToast(page, "Deleted hello");
  await expect(page.getByText("No automations yet")).toBeVisible();
});
