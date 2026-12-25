import { expect, test } from "@playwright/test";
import { lastLink } from "../src/platform/signIn/testing.ts";
import { serveApi } from "./api.ts";
import { expectAccessible, expectToast } from "./support.ts";

test("the first owner invites themselves with the token, then signs in by email", async ({
  page,
}) => {
  const inbox = await serveApi(page, { adminToken: "e2e-admin", signIn: true });

  // The first owner: log in with the token and invite yourself.
  await page.goto("./team");
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Use the admin token" }).click();
  await expect(page.getByLabel("Admin token")).toBeFocused();
  await expectAccessible(page);
  await page.getByLabel("Admin token").fill("e2e-admin");
  await page.getByRole("button", { name: "Log in" }).click();
  const invite = page.getByRole("form", { name: "Invite someone" });
  await invite.getByLabel("Email").fill("owner@example.com");
  await invite.getByLabel("Role").selectOption("owner");
  await invite.getByRole("button", { name: "Invite" }).click();
  await expectToast(page, "Emailed an invitation to owner@example.com");
  await expect(page.getByRole("list", { name: "Invitation list" })).toContainText("owner");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Log out" }).click();

  // The invitation leads to the server; the sign-in link brings them back to the page.
  expect(lastLink(inbox)).toBe("http://127.0.0.1:4319/");
  const byEmail = page.getByRole("form", { name: "Sign in by email" });
  await byEmail.getByLabel("Email").fill("owner@example.com");
  await byEmail.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("owner@example.com");
  const link = lastLink(inbox);
  await page.goto(link);
  await expect(page).toHaveURL(/\/team$/);
  const members = page.getByRole("list", { name: "Member list" });
  await expect(members).toContainText("owner@example.com");
  await expect(members).toContainText("You");
  await expect(members.getByRole("button", { name: /^Remove/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(byEmail).toBeVisible();
  await page.goto(link);
  await expect(page.getByRole("alert")).toContainText("already used");
});

test("explains how to turn user sign-in on while it is off", async ({ page }) => {
  await serveApi(page);
  await page.goto("./team");
  await expect(page.getByText("User sign-in is off")).toBeVisible();
  await expectAccessible(page);
});
