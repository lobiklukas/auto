import { expect, test } from "@playwright/test";
import { serveApi } from "./api.ts";
import { createAutomation, expectAccessible, expectToast } from "./support.ts";

test("lists an automation's deliveries, shows one with its run, and replays it", async ({
  page,
}) => {
  await serveApi(page);
  const id = await createAutomation(page, "hello", async (form) => {
    await form.getByRole("button", { name: "Change the run settings" }).click();
    await form.getByLabel("Deduplicate").selectOption("none");
  });

  // One request to the hook, as a sender would make it, and one manual run.
  const status = await page.evaluate(
    async (path) =>
      (await fetch(path, { method: "POST", body: JSON.stringify({ name: "auto" }) })).status,
    `/hooks/${id}`,
  );
  expect(status).toBe(202);
  await page.getByRole("button", { name: "Run now: hello" }).click();
  const runNow = page.getByRole("form", { name: "Run hello now" });
  await runNow.getByLabel("Event (JSON)").fill('{"by":"hand"}');
  await runNow.getByRole("button", { name: "Queue run" }).click();
  await expectToast(page, "Run queued");
  await expect(page).toHaveURL(/\/runs\/run_\w+$/);

  await page.goto(`./automations`);
  await page.getByRole("button", { name: "More actions for hello" }).click();
  await page.getByRole("menuitem", { name: "Deliveries of hello" }).click();
  await expect(page).toHaveURL(new RegExp(`/deliveries\\?automation=${id}`));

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
  await expectToast(page, /Replayed as dlv_/);
  await expect(history.getByRole("listitem")).toHaveCount(3);
  await page.reload();
  await expect(detail.getByLabel("Body")).toContainText('"name": "auto"');
  await detail.getByRole("link", { name: /^run_/ }).click();
  await expect(page).toHaveURL(/\/runs\/run_\w+$/);
  await expect(page.getByLabel("logs", { exact: true })).toContainText("run run_");
});

test("picking a delivery far down the list keeps the list where it is", async ({ page }) => {
  await serveApi(page);
  const id = await createAutomation(page, "hello");
  for (let n = 0; n < 25; n++) {
    await page.evaluate(
      async ([path, body]) => void (await fetch(path, { method: "POST", body })),
      [`/hooks/${id}`, JSON.stringify({ n })] as const,
    );
  }
  await page.goto("./deliveries");
  const last = page.getByRole("list", { name: "Delivery history" }).getByRole("link").last();
  await last.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);

  await last.click();
  const detail = page.getByRole("region", { name: "Delivery detail" });
  await expect(detail.getByLabel("Body")).toContainText('"n": 0');
  await expect(last).toBeInViewport();
  await expect(last).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
});

test("on a phone, a delivery takes the list's place and leads back to its row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveApi(page);
  const id = await createAutomation(page, "nightly-dependency-upgrade");
  for (let n = 0; n < 20; n++) {
    await page.evaluate(
      async ([path, body]) => void (await fetch(path, { method: "POST", body })),
      [`/hooks/${id}`, JSON.stringify({ n })] as const,
    );
  }

  await page.goto("./deliveries");
  const history = page.getByRole("list", { name: "Delivery history" });
  const detail = page.getByRole("region", { name: "Delivery detail" });
  await expect(history.getByRole("listitem")).toHaveCount(20);
  await expect(detail).toBeHidden();

  const last = history.getByRole("link").last();
  await last.click();
  await expect(history).toBeHidden();
  const back = page.getByRole("link", { name: "All deliveries" });
  await expect(back).toBeInViewport();
  await expect(back).toBeFocused();
  await expect(detail.getByLabel("Body")).toContainText('"n": 0');
  await expectAccessible(page);

  await back.click();
  await expect(detail).toBeHidden();
  await expect(last).toBeInViewport();
  await expect(last).toBeFocused();

  // The browser's Back opens it again, and once more returns to the list.
  await page.goBack();
  await expect(detail.getByLabel("Body")).toContainText('"n": 0');
  await page.goBack();
  await expect(last).toBeInViewport();
});
