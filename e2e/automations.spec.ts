import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { createSecret, expectAccessible } from "./support.ts";

test("binds secrets in the form, then edits the automation into a Sentry trigger", async ({
  page,
}) => {
  await serveApi(page);
  for (const name of ["GH_TOKEN", "SENTRY_CLIENT_SECRET", "SENTRY_AUTH_TOKEN"]) {
    await createSecret(page, name, `${name.toLowerCase()}-value`);
  }

  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  // Submitted empty, each required field says so on its input.
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(form.getByLabel("Name", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("Repository")).toHaveAttribute("aria-required", "true");
  await expectAccessible(page);
  await form.getByLabel("Name").fill("sentry-fix");
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await form.getByRole("checkbox", { name: "GH_TOKEN" }).check();
  await form.getByLabel("Env name for GH_TOKEN").fill("GITHUB_TOKEN");
  await form.getByRole("button", { name: "Create automation" }).click();

  const automations = page.getByRole("region", { name: "Automations" });
  await expect(automations.getByRole("heading", { name: "sentry-fix" })).toBeVisible();
  await expect(automations.locator('[data-trigger="http"]')).toHaveText("HTTP");
  await automations.getByRole("link", { name: "Edit sentry-fix" }).click();

  const edit = page.getByRole("form", { name: "Edit automation" });
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("sentry-fix");
  await expect(edit.getByLabel("Env name for GH_TOKEN")).toHaveValue("GITHUB_TOKEN");
  await edit.getByRole("radio", { name: "Sentry issue webhooks" }).check();
  await edit.getByLabel("Client secret").selectOption("SENTRY_CLIENT_SECRET");
  await edit.getByLabel("API token").selectOption("SENTRY_AUTH_TOKEN");
  await edit.getByRole("checkbox", { name: "Regressions (issue unresolved)" }).check();
  await edit.getByRole("checkbox", { name: "Any project" }).uncheck();
  await edit.getByLabel("Projects").fill("pat-*");
  await edit.getByRole("checkbox", { name: "Any environment" }).uncheck();
  await edit.getByRole("checkbox", { name: "Any level" }).uncheck();
  await edit.getByRole("checkbox", { name: "fatal" }).check();
  await edit.getByRole("button", { name: "Add tag filter" }).click();
  await edit.getByLabel("Tag 1 name").fill("branch");
  await edit.getByLabel("Tag 1 values").fill("main, next");
  await edit.getByRole("button", { name: "Save automation" }).click();

  await expect(automations.locator('[data-trigger="sentry"]')).toHaveText("Sentry");
  await automations.getByRole("link", { name: "Edit sentry-fix" }).click();
  await expect(edit.getByLabel("Client secret")).toHaveValue("SENTRY_CLIENT_SECRET");
  await expect(edit.getByLabel("Projects")).toHaveValue("pat-*");
  await expect(
    edit.getByRole("checkbox", { name: "Regressions (issue unresolved)" }),
  ).toBeChecked();
  await expect(edit.getByRole("checkbox", { name: "fatal" })).toBeChecked();
  await expect(edit.getByLabel("Tag 1 values")).toHaveValue("main, next");
  // An environment filter listing nothing stays set (it matches nothing).
  await expect(edit.getByRole("checkbox", { name: "Any environment" })).not.toBeChecked();
  await expect(edit.getByLabel("Environments")).toHaveValue("");

  // A Sentry hook needs a signed body, but an operator can run it by hand.
  await page.goto("./");
  await automations.getByRole("button", { name: "Run now: sentry-fix" }).click();
  const runNow = automations.getByRole("form", { name: "Run sentry-fix now" });
  await expectAccessible(page);
  await runNow.getByLabel("Event (JSON)").fill('{"issue":"PAT-CM-C"}');
  await runNow.getByLabel("Dedupe key").fill("sentry:7904415565");
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expect(page.getByRole("status")).toHaveText("Run queued.");
  await expect(page.getByRole("region", { name: "Run detail" }).getByLabel("event")).toContainText(
    "PAT-CM-C",
  );
});
