import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { AutomationInput } from "../../../domain/Automation.ts";
import { testAutomation, testSecret } from "../../../domain/testing.ts";
import { AutomationFormNoDeps, SaveAutomation } from "./AutomationForm.ts";
import { AutomationFormEvents, AutomationFormMessage } from "./AutomationFormModel.ts";

const secrets = [
  testSecret({ id: "sec_00000000000000000000000001", name: "GH_TOKEN", description: "GitHub" }),
  testSecret({ id: "sec_00000000000000000000000002", name: "SENTRY_CLIENT_SECRET" }),
  testSecret({ id: "sec_00000000000000000000000003", name: "SENTRY_AUTH_TOKEN" }),
];

const createButton = HtmlLocator.role("button", { name: "Create automation" });
const label = HtmlLocator.label;
const checkbox = (name: string | RegExp) => HtmlLocator.role("checkbox", { name });

/** A create form past its secrets load. */
const createScene = HtmlScene.make(AutomationFormNoDeps, { automation: null }).pipe(
  Effect.map((s) => s.loaded("secrets", secrets)),
);

const base = {
  name: "Deploy docs",
  repo: "https://example.com/docs.git",
  ref: null,
  autoDir: ".auto",
  env: [],
  secrets: [],
  trigger: { kind: "http" },
  concurrency: 1,
  maxAttempts: 3,
  dedupe: "active",
  enabled: true,
} satisfies AutomationInput;

describe("AutomationForm", () => {
  it.effect("shows validation errors when the form is submitted empty or out of range", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Concurrency"), "0")
        .click(createButton)
        .expect(Locator.text("Name is required"))
        .toExist()
        .expect(Locator.text("Repository is required"))
        .toExist()
        .expect(Locator.text("Use a whole number from 1 to 32"))
        .toExist()
        .expect(label("Name"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(label("Name"))
        .toHaveAttribute("aria-describedby", "automation-name-description")
        .expectNone();
    }),
  );

  it.effect("creates an automation with its policy, env vars and secret bindings", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Name"), "Deploy docs")
        .type(label("Repository"), "https://example.com/docs.git")
        .type(label("Branch or commit"), "main")
        .type(label("Concurrency"), "2")
        .change(label("Deduplicate"), "none")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 key" }), "MODE")
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "docs")
        .expect(Locator.text("GitHub"))
        .toExist()
        .change(checkbox("GH_TOKEN"), { checked: true })
        .type(HtmlLocator.role("textbox", { name: "Env name for GH_TOKEN" }), "GITHUB_TOKEN")
        .change(checkbox("SENTRY_AUTH_TOKEN"), { checked: true })
        .change(label("Token secret"), "GH_TOKEN")
        .change(checkbox(/^Enabled/), { checked: false })
        .click(createButton)
        .expectExact(
          SaveAutomation.make({
            id: null,
            input: {
              ...base,
              ref: "main",
              env: [{ key: "MODE", value: "docs" }],
              secrets: [
                { secret: "GH_TOKEN", env: "GITHUB_TOKEN" },
                { secret: "SENTRY_AUTH_TOKEN" },
              ],
              trigger: { kind: "http", tokenSecret: "GH_TOKEN" },
              concurrency: 2,
              dedupe: "none",
              enabled: false,
            },
          }),
        )
        .resolve(SaveAutomation, AutomationFormMessage.SucceededSaveAutomation())
        .emitted(AutomationFormEvents.Saved());
    }),
  );

  it.effect("shows each row's problem on its input before it sends anything", () =>
    Effect.gen(function* () {
      const envName = HtmlLocator.role("textbox", { name: "Env name for GH_TOKEN" });
      const variableKey = HtmlLocator.role("textbox", { name: "Variable 1 key" });
      const s = yield* createScene;
      s.type(label("Name"), "n")
        .type(label("Repository"), "r")
        .change(checkbox("GH_TOKEN"), { checked: true })
        .type(envName, "1BAD")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "orphan")
        .expect(envName)
        .toHaveAttribute("aria-invalid", false)
        .click(createButton)
        .expectNone()
        .expect(envName)
        .toHaveAttribute("aria-invalid", "true")
        .expect(envName)
        .toHaveAttribute("aria-describedby", "secret-GH_TOKEN-env-description")
        .expect(Locator.attr("id", "secret-GH_TOKEN-env-description"))
        .toHaveText("Use letters, digits and underscores, not starting with a digit")
        .expect(variableKey)
        .toHaveAttribute("aria-invalid", "true")
        .expect(Locator.attr("id", "row-0-key-description"))
        .toHaveText("Name the variable")
        .type(variableKey, "MODE")
        .type(envName, "GITHUB_TOKEN")
        .expect(variableKey)
        .toHaveAttribute("aria-invalid", false)
        .click(createButton)
        .expectExact(
          SaveAutomation.make({
            id: null,
            input: {
              ...base,
              name: "n",
              repo: "r",
              env: [{ key: "MODE", value: "orphan" }],
              secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }],
            },
          }),
        )
        .resolve(SaveAutomation, AutomationFormMessage.SucceededSaveAutomation())
        .emitted(AutomationFormEvents.Saved());
    }),
  );

  it.effect("keeps showing a secret the trigger names that the list lacks", () =>
    Effect.gen(function* () {
      const automation = testAutomation({
        trigger: { kind: "http", tokenSecret: "DELETED_TOKEN" },
      });
      const s = yield* HtmlScene.make(AutomationFormNoDeps, { automation });
      s.loaded("secrets", secrets)
        .expect(label("Token secret"))
        .toHaveValue("DELETED_TOKEN")
        .expect(HtmlLocator.role("option", { name: "DELETED_TOKEN (missing)" }))
        .toExist();
    }),
  );

  it.effect("sends a Sentry trigger with every filter", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Name"), "Deploy docs")
        .type(label("Repository"), "https://example.com/docs.git")
        .change(HtmlLocator.role("radio", { name: "Sentry issue webhooks" }), { checked: true })
        .click(createButton)
        .expect(Locator.text("Choose the client secret"))
        .toExist()
        .expect(Locator.text("Choose the API token"))
        .toExist()
        .expectNone()
        .change(label("Client secret"), "SENTRY_CLIENT_SECRET")
        .change(label("API token"), "SENTRY_AUTH_TOKEN")
        .type(label("Sentry URL"), "https://de.sentry.io")
        .change(checkbox("Regressions (issue unresolved)"), { checked: true })
        .change(checkbox("Any project"), { checked: false })
        .type(label("Projects"), "pat-*, simo")
        .change(checkbox("Any environment"), { checked: false })
        .type(label("Environments"), "ci-v2")
        .change(checkbox("Any level"), { checked: false })
        .change(checkbox("error"), { checked: true })
        .change(checkbox("fatal"), { checked: true })
        .change(checkbox("Unhandled errors only"), { checked: true })
        .type(label("Minimum events"), "2")
        .click(HtmlLocator.role("button", { name: "Add tag filter" }))
        .type(HtmlLocator.role("textbox", { name: "Tag 1 name" }), "branch")
        .type(HtmlLocator.role("textbox", { name: "Tag 1 values" }), "main, MOB-00000-new-pat")
        .click(createButton)
        .expectExact(
          SaveAutomation.make({
            id: null,
            input: {
              ...base,
              trigger: {
                kind: "sentry",
                clientSecret: "SENTRY_CLIENT_SECRET",
                authToken: "SENTRY_AUTH_TOKEN",
                baseUrl: "https://de.sentry.io",
                filters: {
                  on: ["created", "regression"],
                  projects: ["pat-*", "simo"],
                  environments: ["ci-v2"],
                  tags: { branch: ["main", "MOB-00000-new-pat"] },
                  levels: ["error", "fatal"],
                  unhandledOnly: true,
                  minEvents: 2,
                },
              },
            },
          }),
        )
        .resolve(
          SaveAutomation,
          AutomationFormMessage.FailedSaveAutomation({ reason: "unknown secret NOPE" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("unknown secret NOPE");
    }),
  );

  it.effect("fills in the automation it edits and saves every field of it", () =>
    Effect.gen(function* () {
      const automation = testAutomation({
        name: "Sentry fix",
        ref: "develop",
        secrets: [{ secret: "GH_TOKEN" }],
        trigger: {
          kind: "sentry",
          clientSecret: "SENTRY_CLIENT_SECRET",
          authToken: "SENTRY_AUTH_TOKEN",
          filters: {
            on: ["regression"],
            levels: ["fatal"],
            environments: [],
            tags: { branch: ["main"] },
          },
        },
      });
      const s = yield* HtmlScene.make(AutomationFormNoDeps, { automation });
      s.loaded("secrets", secrets)
        .expect(label("Name"))
        .toHaveValue("Sentry fix")
        .expect(checkbox("GH_TOKEN"))
        .toBeChecked()
        .expect(checkbox("Any environment"))
        .toBeChecked(false)
        .expect(label("Environments"))
        .toHaveValue("")
        .expect(checkbox("Any project"))
        .toBeChecked()
        .expect(HtmlLocator.role("textbox", { name: "Tag 1 values" }))
        .toHaveValue("main")
        .type(label("Name"), "Sentry autofix")
        .click(HtmlLocator.role("button", { name: "Save automation" }))
        .expectExact(
          SaveAutomation.make({
            id: automation.id,
            input: {
              ...base,
              name: "Sentry autofix",
              repo: automation.repo,
              ref: "develop",
              env: [{ key: "NODE_ENV", value: "production" }],
              secrets: [{ secret: "GH_TOKEN" }],
              trigger: automation.trigger,
            },
          }),
        )
        .resolve(SaveAutomation, AutomationFormMessage.SucceededSaveAutomation())
        .emitted(AutomationFormEvents.Saved());
    }),
  );
});
