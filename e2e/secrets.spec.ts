import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { createSecret, expectAccessible } from "./support.ts";

test("creates, rotates, describes and deletes secrets, never showing a value", async ({ page }) => {
  await serveApi(page);
  await createSecret(page, "GH_TOKEN", "ghp_super_secret");
  await createSecret(page, "SPARE", "spare-value");
  await expect(page.getByText("ghp_super_secret")).toHaveCount(0);

  const list = page.getByRole("list", { name: "Secret list" });
  await list.getByRole("button", { name: "Rotate GH_TOKEN" }).click();
  // Saved empty, the editor says so on its input.
  await page.getByRole("button", { name: "Save value" }).click();
  await expect(page.getByLabel("New value")).toHaveAttribute("aria-invalid", "true");
  await expectAccessible(page);
  await page.getByLabel("New value").fill("ghp_rotated");
  await page.getByRole("button", { name: "Save value" }).click();
  await expect(page.getByRole("status")).toHaveText("Rotated GH_TOKEN.");
  await expect(page.getByText("ghp_rotated")).toHaveCount(0);

  await list.getByRole("button", { name: "Edit description of GH_TOKEN" }).click();
  await page.getByLabel("New description").fill("GitHub, for PRs");
  await page.getByRole("button", { name: "Save description" }).click();
  await expect(list.getByText("GitHub, for PRs")).toBeVisible();

  // A secret an automation uses cannot be deleted; the page names the automation.
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByLabel("Name").fill("uses-gh");
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await form.getByRole("checkbox", { name: "GH_TOKEN" }).check();
  await form.getByRole("button", { name: "Create automation" }).click();
  await expect(page.getByRole("heading", { name: "uses-gh" })).toBeVisible();

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Secrets" })
    .click();
  await expect(list.getByText("uses-gh")).toBeVisible();
  await list.getByRole("button", { name: "Delete GH_TOKEN" }).click();
  await list.getByRole("button", { name: "Confirm delete GH_TOKEN" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "GH_TOKEN is used by uses-gh: remove it from them first.",
  );
  await list.getByRole("button", { name: "Delete SPARE" }).click();
  await list.getByRole("button", { name: "Confirm delete SPARE" }).click();
  await expect(page.getByRole("status")).toHaveText("Deleted SPARE.");
  await expect(list.getByRole("heading", { name: "SPARE" })).toHaveCount(0);
});
