import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { createAutomation, createSecret, expectAccessible, expectToast } from "./support.ts";

test("binds secrets in the form, then edits the automation into a Sentry trigger", async ({
  page,
}) => {
  await serveApi(page);
  for (const name of ["GH_TOKEN", "SENTRY_CLIENT_SECRET", "SENTRY_AUTH_TOKEN"]) {
    await createSecret(page, name, `${name.toLowerCase()}-value`);
  }

  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  // On a phone the submit is below the form: submitted empty, the first required
  // field says so, in view and focused.
  await page.setViewportSize({ width: 390, height: 844 });
  const repository = form.getByLabel("Repository");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(repository).not.toBeInViewport();
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(repository).toHaveAttribute("aria-invalid", "true");
  await expect(repository).toBeFocused();
  await expect(form.getByText("Repository is required")).toBeInViewport();
  await expect(form.getByText("Name is required")).toBeVisible();
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await form.getByLabel("Name", { exact: true }).fill("sentry-fix");
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await form.getByLabel("Add a secret").selectOption("GH_TOKEN");
  await form.getByLabel("Env name for GH_TOKEN").fill("GITHUB_TOKEN");
  await form.getByRole("button", { name: "Create automation" }).click();

  await expectToast(page, "Created sentry-fix");
  await expect(page.getByRole("heading", { level: 1, name: "sentry-fix" })).toBeVisible();
  await expect(page.locator('main [data-trigger="http"]').first()).toHaveText("HTTP");
  await page.getByRole("link", { name: "Edit sentry-fix" }).click();

  const edit = page.getByRole("form", { name: "Edit automation" });
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("sentry-fix");
  await expect(edit.getByLabel("Env name for GH_TOKEN")).toHaveValue("GITHUB_TOKEN");
  await edit.getByRole("radio", { name: "Sentry" }).click();
  await edit.getByLabel("Client secret").selectOption("SENTRY_CLIENT_SECRET");
  await edit.getByLabel("API token").selectOption("SENTRY_AUTH_TOKEN");
  await edit.getByRole("checkbox", { name: "Regressions" }).check();
  await edit.getByRole("button", { name: "Add filters" }).click();
  await edit.getByLabel("Projects").fill("pat-*");
  for (const level of ["debug", "info", "warning", "error"]) {
    await edit.getByRole("checkbox", { name: level, exact: true }).uncheck();
  }
  await edit.getByRole("button", { name: "Add tag filter" }).click();
  await edit.getByLabel("Tag 1 name").fill("branch");
  await edit.getByLabel("Tag 1 values").fill("main, next");
  await expect(edit.getByRole("complementary", { name: "Preview" })).toContainText(
    "A new or returning Sentry issue, in pat-*, at level fatal, tagged branch: main or next",
  );
  await expectAccessible(page);
  await edit.getByRole("button", { name: "Save automation" }).click();

  await expectToast(page, "Saved sentry-fix");
  await expect(page.locator('main [data-trigger="sentry"]').first()).toHaveText("Sentry");
  await page.getByRole("link", { name: "Edit sentry-fix" }).click();
  await expect(edit.getByLabel("Client secret")).toHaveValue("SENTRY_CLIENT_SECRET");
  await expect(edit.getByLabel("Projects")).toHaveValue("pat-*");
  await expect(edit.getByRole("checkbox", { name: "Regressions" })).toBeChecked();
  await expect(edit.getByRole("checkbox", { name: "fatal" })).toBeChecked();
  await expect(edit.getByLabel("Tag 1 values")).toHaveValue("main, next");
  await expect(edit.getByRole("checkbox", { name: "error", exact: true })).not.toBeChecked();
  await expect(edit.getByLabel("Environments")).toHaveValue("");

  // A Sentry hook needs a signed body, but an operator can run it by hand.
  await page.goto("./automations");
  await page.getByRole("button", { name: "Run now: sentry-fix" }).click();
  const runNow = page.getByRole("form", { name: "Run sentry-fix now" });
  await expectAccessible(page);
  await runNow.getByLabel("Event (JSON)").fill('{"issue":"PAT-CM-C"}');
  await runNow.getByLabel("Dedupe key").fill("sentry:7904415565");
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expectToast(page, "Run queued");
  await expect(page).toHaveURL(/\/runs\/run_\w+$/);
  await expect(page.getByLabel("event", { exact: true })).toContainText("PAT-CM-C");
});

test("creates a weekly schedule and the secret it needs without leaving the form", async ({
  page,
}) => {
  await serveApi(page);
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByLabel("Repository").fill("git@github.com:acme/api.git");
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("api");

  await form.getByRole("radio", { name: "Schedule" }).click();
  await form.getByRole("radio", { name: "Weekly" }).click();
  await form.getByLabel("Day").selectOption("Friday");
  await form.getByLabel("Time", { exact: true }).fill("17:30");
  await form.getByLabel("Timezone").fill("Europe/Berlin");
  const preview = form.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("Every Friday at 17:30, Europe/Berlin runs");
  await expect(preview.getByRole("list", { name: "Next runs" }).getByRole("listitem")).toHaveCount(
    3,
  );
  await expectAccessible(page);

  await form.getByLabel("Add a secret").selectOption("New secret…");
  const sheet = page.getByRole("dialog", { name: "New secret" });
  await expectAccessible(page);
  await sheet.getByLabel("Name").fill("GH_TOKEN");
  await sheet.getByLabel("Value").fill("ghp_value");
  await sheet.getByRole("button", { name: "Create secret" }).click();
  await expect(sheet).toBeHidden();
  await expect(form.getByLabel("Env name for GH_TOKEN")).toBeVisible();
  // What was typed is still there.
  await expect(form.getByLabel("Repository")).toHaveValue("git@github.com:acme/api.git");

  await preview.getByRole("tab", { name: "automation.json" }).click();
  await expect(preview).toContainText('"cron": "30 17 * * 5"');
  await expect(preview).toContainText('"secret": "GH_TOKEN"');
  await expectAccessible(page);

  await form.getByRole("button", { name: "Create automation" }).click();
  await expectToast(page, "Created api");
  await expect(page.locator('main [data-trigger="schedule"]').first()).toBeVisible();
});

test("keeps the submit in view beside a long preview", async ({ page }) => {
  await serveApi(page);
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByRole("radio", { name: "Sentry" }).click();
  const create = form.getByRole("button", { name: "Create automation" });
  await expect(create).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(create).toBeInViewport({ ratio: 1 });
});

test("waits for a new automation's first event, and follows it until one gets through", async ({
  page,
}) => {
  await serveApi(page);
  await createSecret(page, "HOOK_TOKEN", "s3cret");
  const id = await createAutomation(page, "hooked", async (form) => {
    await form.getByLabel("Token secret").selectOption("HOOK_TOKEN");
  });
  const send = (query: string) =>
    page.evaluate(
      async (path) => (await fetch(path, { method: "POST", body: '{"name":"Ada"}' })).status,
      `/hooks/${id}${query}`,
    );

  const status = page
    .getByRole("main")
    .getByRole("status")
    .filter({ hasText: /event|request/ });
  await expect(status).toContainText("Waiting for the first event");
  await expectAccessible(page);

  // Nothing is reloaded from here on: the page follows by itself.
  expect(await send("")).toBe(401);
  await expect(status).toContainText("The last request was refused");
  await expect(status).toContainText("token required");
  await expectAccessible(page);

  expect(await send("?token=s3cret")).toBe(202);
  await expect(status).toContainText("First event received");
  const runs = page.getByRole("table", { name: "Recent runs of hooked" });
  await expect(runs.locator("[data-run-id]")).toHaveCount(1);
  await expectAccessible(page);
  await status.getByRole("link", { name: "View run" }).click();
  await expect(page).toHaveURL(/\/runs\/run_\w+$/);

  // Once connected, a later visit has nothing to say about it.
  await page.goto(`./automations/${id}`);
  await expect(runs).toBeVisible();
  await expect(status).toHaveCount(0);
});
