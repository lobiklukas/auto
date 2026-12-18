import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { expectAccessible } from "./support.ts";

test("asks for the admin token when the API answers 401, then logs in and out", async ({
  page,
}) => {
  await serveApi(page, { adminToken: "e2e-admin" });
  await page.goto("./secrets");
  const login = page.getByRole("form", { name: "Log in" });
  await expect(login).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expectAccessible(page);

  await login.getByLabel("Admin token").fill("wrong");
  await login.getByRole("button", { name: "Log in" }).click();
  await expect(login.getByRole("alert")).toHaveText("That token is not the admin token.");

  await login.getByLabel("Admin token").fill("e2e-admin");
  await login.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("form", { name: "Create secret" })).toBeVisible();
  await expect(page.getByText("No secrets yet")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("form", { name: "Create secret" })).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(login).toBeVisible();
  await page.reload();
  await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();
});
