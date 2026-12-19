/** Helpers shared by the browser tests. */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** The page's uncaught errors and console errors, as they happen. */
export const collectErrors = (page: Page) => {
  const errors: Array<string> = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
};

/**
 * Fails with axe's WCAG A/AA violations on the page as it is now. Transitions
 * are switched off first, so no colour is sampled halfway through one.
 */
export const expectAccessible = async (page: Page) => {
  await page.addStyleTag({
    content: "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    results.violations.map((violation) => ({
      id: violation.id,
      nodes: violation.nodes.map((node) => `${node.html}: ${node.failureSummary ?? ""}`),
    })),
  ).toEqual([]);
};

/** The toasts' live region; each toast is a dialog named by its title. */
export const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

/** Waits for a toast whose text contains `text`. */
export const expectToast = async (page: Page, text: string | RegExp) =>
  expect(toasts(page).getByRole("dialog").filter({ hasText: text }).first()).toBeVisible();

/** Fills and submits the create form on /automations/new, landing on the automation's page. */
export const createAutomation = async (
  page: Page,
  name: string,
  fill: (form: ReturnType<Page["getByRole"]>) => Promise<void> = async () => {},
) => {
  await page.goto("./automations/new");
  const form = page.getByRole("form", { name: "Create automation" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Repository").fill("examples/hello-auto");
  await fill(form);
  await form.getByRole("button", { name: "Create automation" }).click();
  await expectToast(page, `Created ${name}`);
  await expect(page).toHaveURL(/\/automations\/aut_\w+$/);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return /\/automations\/(aut_\w+)$/.exec(page.url())?.[1] ?? "";
};

/** Creates a secret on the secrets page. */
export const createSecret = async (page: Page, name: string, value: string) => {
  await page.goto("./secrets");
  const form = page.getByRole("form", { name: "Create secret" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Value").fill(value);
  await form.getByRole("button", { name: "Create secret" }).click();
  await expectToast(page, `Created secret ${name}`);
};
