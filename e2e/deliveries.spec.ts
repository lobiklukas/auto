import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { expectAccessible } from "./support.ts";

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

  // One request to the hook, as a sender would make it, and one manual run.
  const automations = page.getByRole("region", { name: "Automations" });
  const hook = (await automations.getByText(/^POST \/hooks\//).textContent())?.slice(5) ?? "";
  const status = await page.evaluate(
    async (path) =>
      (await fetch(path, { method: "POST", body: JSON.stringify({ name: "auto" }) })).status,
    hook,
  );
  expect(status).toBe(202);
  await automations.getByRole("button", { name: "Run now: hello" }).click();
  const runNow = automations.getByRole("form", { name: "Run hello now" });
  await runNow.getByLabel("Event (JSON)").fill('{"by":"hand"}');
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expect(page.getByRole("status")).toHaveText("Run queued.");
  await automations.getByRole("link", { name: "Deliveries of hello" }).click();

  const history = page.getByRole("list", { name: "Delivery history" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  const detail = page.getByRole("region", { name: "Delivery detail" });
  const accepted = history.getByRole("link", { name: /accepted/ });
  await accepted.first().click();
  await expect(page).toHaveURL(/delivery=dlv_/);
  await expect(detail.getByText("manual", { exact: true })).toBeVisible();
  await expect(detail.getByLabel("Body")).toContainText('"by": "hand"');
  await expect(accepted.first()).toHaveAttribute("aria-current", "true");
  await expectAccessible(page);

  await accepted.last().click();
  await expect(detail.getByLabel("Body")).toContainText('"name": "auto"');
  await expect(detail.getByLabel("Headers")).toContainText("content-type");
  await expect(detail.getByLabel("Event")).toContainText('"name": "auto"');
  // The run's status as of the read; the fake executor may not have finished it yet.
  await expect(
    detail.getByRole("link", { name: /^run_\w+ \((queued|running|succeeded)\)$/ }),
  ).toBeVisible();

  await detail.getByRole("button", { name: "Replay" }).click();
  await expect(page.getByRole("status")).toContainText("Replayed as dlv_");
  await expect(history.getByRole("listitem")).toHaveCount(3);
  await page.reload();
  await expect(detail.getByLabel("Body")).toContainText('"name": "auto"');
  await detail.getByRole("link", { name: /^run_/ }).click();
  await expect(page.getByRole("region", { name: "Run detail" }).getByLabel("logs")).toContainText(
    "run run_",
  );
});
