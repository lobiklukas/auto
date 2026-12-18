import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";

test("lists an automation's deliveries, shows one with its run, and replays it", async ({
  page,
}) => {
  await serveApi(page);
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByLabel("Name").fill("hello");
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await form.getByLabel("Deduplicate").selectOption("none");
  await form.getByRole("button", { name: "Create automation" }).click();

  const automations = page.getByRole("region", { name: "Automations" });
  await automations.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByRole("status")).toHaveText("Run queued.");
  await automations.getByRole("link", { name: "Deliveries of hello" }).click();

  const history = page.getByRole("list", { name: "Delivery history" });
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await history.getByRole("button", { name: /accepted/ }).click();
  const detail = page.getByRole("region", { name: "Delivery detail" });
  await expect(detail.getByLabel("Body")).toContainText('"name": "auto"');
  await expect(detail.getByLabel("Headers")).toContainText("content-type");
  await expect(detail.getByLabel("Event")).toContainText('"name": "auto"');
  // The run's status as of the click; the fake executor may not have finished it yet.
  await expect(
    detail.getByRole("link", { name: /^run_\w+ \((queued|running|succeeded)\)$/ }),
  ).toBeVisible();

  await detail.getByRole("button", { name: "Replay" }).click();
  await expect(page.getByRole("status")).toContainText("Replayed as dlv_");
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await detail.getByRole("link", { name: /^run_/ }).click();
  await expect(page.getByRole("region", { name: "Run detail" }).getByLabel("logs")).toContainText(
    "run run_",
  );
});
