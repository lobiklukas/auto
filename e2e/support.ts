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
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; }" });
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

/** Creates a secret on the secrets page. */
export const createSecret = async (page: Page, name: string, value: string) => {
  await page.goto("./secrets");
  const form = page.getByRole("form", { name: "Create secret" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Value").fill(value);
  await form.getByRole("button", { name: "Create secret" }).click();
  await expect(page.getByRole("status")).toHaveText(`Created secret ${name}.`);
};
