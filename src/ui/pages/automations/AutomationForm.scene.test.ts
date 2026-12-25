import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import {
  Checkbox as CheckboxPrimitive,
  CheckboxEvents,
  RadioGroup,
  RadioGroupEvents,
  Tabs,
  TabsEvents,
} from "effect/ui/kit";
import { Locator } from "effect/ui/testing";
import type { AutomationInput } from "../../../domain/Automation.ts";
import { testAutomation, testSecret } from "../../../domain/testing.ts";
import { NewSecretForm, NewSecretFormEvents } from "../secrets/NewSecretForm.ts";
import { AutomationFormNoDeps, FocusFirstProblem, SaveAutomation } from "./AutomationForm.ts";
import { AutomationFormEvents, AutomationFormMessage } from "./AutomationFormModel.ts";

const secrets = [
  testSecret({ id: "sec_00000000000000000000000001", name: "GH_TOKEN", description: "GitHub" }),
  testSecret({ id: "sec_00000000000000000000000002", name: "SENTRY_CLIENT_SECRET" }),
  testSecret({ id: "sec_00000000000000000000000003", name: "SENTRY_AUTH_TOKEN" }),
];

const createButton = HtmlLocator.role("button", { name: "Create automation" });
const label = HtmlLocator.label;
const addSecret = label("Add a secret");
const changeRuns = HtmlLocator.role("button", { name: "Change the run settings" });
const inWords = Locator.attr("data-slot", "automation-in-words");
const status = Locator.attr("data-slot", "form-status");
const checkbox = (name: string | RegExp) => HtmlLocator.role("checkbox", { name });
/**
 * A kit checkbox is a headless child: a Scene renders its button but does not
 * run its `update`, so a toggle is the child's `Toggled`, found by its key (the
 * checkbox's id).
 */
const toggled = (checked: boolean) => CheckboxEvents.Toggled({ checked });
/** What a submit with problems runs instead of a save. */
const focusedFirstProblem = FocusFirstProblem.make({}).pipe(Command.asNoop);
/** What the API answers a save with. */
const stored = testAutomation({ name: "Deploy docs" });

/** A create form past its secrets load. */
const createScene = HtmlScene.make(AutomationFormNoDeps, { automation: null }).pipe(
  Effect.map((s) => s.loaded("secrets", secrets)),
);

const webhookSecrets = [
  ...secrets,
  testSecret({ id: "sec_00000000000000000000000004", name: "SLACK_WEBHOOK", description: "Slack" }),
];

const webhookScene = HtmlScene.make(AutomationFormNoDeps, { automation: null }).pipe(
  Effect.map((s) => s.loaded("secrets", webhookSecrets)),
);

const base = {
  name: "Deploy docs",
  repo: "https://example.com/docs.git",
  ref: null,
  autoDir: ".auto",
  env: [],
  secrets: [],
  trigger: { kind: "http" },
  notify: null,
  concurrency: 1,
  maxAttempts: 3,
  dedupe: "active",
  enabled: true,
} satisfies AutomationInput;

describe("AutomationForm", () => {
  it.effect("shows validation errors when the form is submitted empty or out of range", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.click(changeRuns)
        .type(label("Concurrency"), "0")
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
        .expectExact(focusedFirstProblem)
        .resolve(FocusFirstProblem, undefined)
        .expectNone();
    }),
  );

  it.effect("creates an automation with its policy, env vars and secret bindings", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Name"), "Deploy docs")
        .type(label("Repository"), "https://example.com/docs.git")
        .type(label("Branch or commit"), "main")
        .click(changeRuns)
        .type(label("Concurrency"), "2")
        .change(label("Deduplicate"), "none")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 key" }), "MODE")
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "docs")
        .change(addSecret, "GH_TOKEN")
        .expect(Locator.text("GitHub"))
        .toExist()
        .expect(addSecret)
        .toHaveValue("")
        .type(HtmlLocator.role("textbox", { name: "Env name for GH_TOKEN" }), "GITHUB_TOKEN")
        .change(addSecret, "SENTRY_AUTH_TOKEN")
        .change(addSecret, "SENTRY_CLIENT_SECRET")
        .click(HtmlLocator.role("button", { name: "Remove SENTRY_CLIENT_SECRET" }))
        .change(label("Token secret"), "GH_TOKEN")
        .expect(HtmlLocator.role("switch", { name: /^Enabled/ }))
        .toHaveAttribute("aria-checked", "true")
        .click(HtmlLocator.role("switch", { name: /^Enabled/ }))
        .expect(HtmlLocator.role("switch", { name: /^Enabled/ }))
        .toHaveAttribute("aria-checked", "false")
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
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );

  it.effect("creates an automation with a webhook notification rule", () =>
    Effect.gen(function* () {
      const s = yield* webhookScene;
      s.type(label("Name"), "Deploy docs")
        .type(label("Repository"), "https://example.com/docs.git")
        .click(changeRuns)
        .change(label("Webhook secret"), "SLACK_WEBHOOK")
        .expect(checkbox("Failed"))
        .toBeChecked()
        .expect(checkbox("Interrupted"))
        .toBeChecked()
        .childEmit(CheckboxPrimitive, "notify-on-interrupted", toggled(false))
        .expect(checkbox("Interrupted"))
        .toBeChecked(false)
        .click(createButton)
        .expectExact(
          SaveAutomation.make({
            id: null,
            input: {
              ...base,
              name: "Deploy docs",
              repo: "https://example.com/docs.git",
              notify: { secret: "SLACK_WEBHOOK", on: ["failed"] },
            },
          }),
        )
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );

  it.effect("refuses a notification rule with no outcomes selected", () =>
    Effect.gen(function* () {
      const s = yield* webhookScene;
      s.type(label("Name"), "Deploy docs")
        .type(label("Repository"), "https://example.com/docs.git")
        .click(changeRuns)
        .change(label("Webhook secret"), "SLACK_WEBHOOK")
        .childEmit(CheckboxPrimitive, "notify-on-failed", toggled(false))
        .childEmit(CheckboxPrimitive, "notify-on-interrupted", toggled(false))
        .click(createButton)
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/notify on must list at least one outcome/)
        .expectNone();
    }),
  );

  it.effect("fills in a notify rule and clears it when no secret is chosen", () =>
    Effect.gen(function* () {
      const automation = testAutomation({
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      });
      const s = yield* HtmlScene.make(AutomationFormNoDeps, { automation });
      s.loaded("secrets", webhookSecrets)
        .expect(HtmlLocator.role("group", { name: "Runs" }))
        .toHaveText(/SLACK_WEBHOOK is notified when a run is failed or interrupted\./)
        .click(changeRuns)
        .expect(label("Webhook secret"))
        .toHaveValue("SLACK_WEBHOOK")
        .expect(checkbox("Failed"))
        .toBeChecked()
        .expect(checkbox("Interrupted"))
        .toBeChecked()
        .change(label("Webhook secret"), "")
        .expect(checkbox("Failed"))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Save automation" }))
        .expectExact(
          SaveAutomation.make({
            id: automation.id,
            input: {
              ...base,
              name: automation.name,
              repo: automation.repo,
              env: [{ key: "NODE_ENV", value: "production" }],
              notify: null,
            },
          }),
        )
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );

  it.effect("shows each row's problem on its input before it sends anything", () =>
    Effect.gen(function* () {
      const envName = HtmlLocator.role("textbox", { name: "Env name for GH_TOKEN" });
      const variableKey = HtmlLocator.role("textbox", { name: "Variable 1 key" });
      const s = yield* createScene;
      s.type(label("Name"), "n")
        .type(label("Repository"), "r")
        .change(addSecret, "GH_TOKEN")
        .type(envName, "1BAD")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "orphan")
        .expect(envName)
        .toHaveAttribute("aria-invalid", false)
        .click(createButton)
        .expectExact(focusedFirstProblem)
        .resolve(FocusFirstProblem, undefined)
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
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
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
        .expect(HtmlLocator.role("radio", { name: "HTTP" }))
        .toHaveAttribute("aria-checked", "true")
        .expect(HtmlLocator.role("radio", { name: "Sentry" }))
        .toHaveAttribute("aria-checked", "false")
        .childEmit(RadioGroup, "trigger", RadioGroupEvents.Picked({ value: "sentry" }))
        .expect(HtmlLocator.role("radio", { name: "Sentry" }))
        .toHaveAttribute("aria-checked", "true")
        .click(createButton)
        .expect(Locator.text("Choose the client secret"))
        .toExist()
        .expect(Locator.text("Choose the API token"))
        .toExist()
        .expectExact(focusedFirstProblem)
        .resolve(FocusFirstProblem, undefined)
        .expectNone()
        .change(label("Client secret"), "SENTRY_CLIENT_SECRET")
        .change(label("API token"), "SENTRY_AUTH_TOKEN")
        .type(label("Sentry URL"), "https://de.sentry.io")
        .expect(checkbox("Regressions"))
        .toBeChecked(false)
        .childEmit(CheckboxPrimitive, "sentry-on-regression", toggled(true))
        .expect(label("Projects"))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Add filters" }))
        .type(label("Projects"), "pat-*, simo")
        .type(label("Environments"), "ci-v2")
        .expect(checkbox("error"))
        .toBeChecked()
        .childEmit(CheckboxPrimitive, "sentry-level-debug", toggled(false))
        .childEmit(CheckboxPrimitive, "sentry-level-info", toggled(false))
        .childEmit(CheckboxPrimitive, "sentry-level-warning", toggled(false))
        .expect(checkbox("Unhandled errors only"))
        .toBeChecked(false)
        .childEmit(CheckboxPrimitive, "sentry-unhandled-only", toggled(true))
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

  it.effect("creates a schedule from a rhythm, showing its next runs", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Repository"), "https://example.com/docs.git")
        .type(label("Name"), "Deploy docs")
        .childEmit(RadioGroup, "trigger", RadioGroupEvents.Picked({ value: "schedule" }))
        .expect(HtmlLocator.role("radio", { name: "Schedule" }))
        .toHaveAttribute("aria-checked", "true")
        .expect(label("Token secret"))
        .toBeAbsent()
        // A new schedule starts as every night, in the reader's timezone.
        .expect(label("Timezone"))
        .toHaveValue("UTC")
        .expect(HtmlLocator.role("list", { name: "Next runs" }))
        .toHaveText(/03:00/)
        .childEmit(RadioGroup, "rhythm", RadioGroupEvents.Picked({ value: "week" }))
        .change(label("Day"), "5")
        .type(label("Time"), "")
        .click(createButton)
        .expect(Locator.text("Choose a time"))
        .toExist()
        .expectExact(focusedFirstProblem)
        .resolve(FocusFirstProblem, undefined)
        .type(label("Time"), "17:30")
        .type(label("Timezone"), "Asia/Tokyo")
        .expect(inWords)
        .toHaveText(/^Every Friday at 17:30, Asia\/Tokyo runs .auto from https:/)
        .expect(
          Locator.inside(
            HtmlLocator.role("list", { name: "Next runs" }),
            HtmlLocator.role("listitem"),
          ),
        )
        .toHaveCount(3)
        .expect(HtmlLocator.role("list", { name: "Next runs" }))
        .toHaveText(/Fri, .*17:30/)
        .click(createButton)
        .expectExact(
          SaveAutomation.make({
            id: null,
            input: {
              ...base,
              trigger: { kind: "schedule", cron: "30 17 * * 5", timezone: "Asia/Tokyo" },
            },
          }),
        )
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );

  it.effect("keeps a cron no rhythm can say, and says why another is invalid", () =>
    Effect.gen(function* () {
      const automation = testAutomation({
        name: "Weekdays",
        trigger: { kind: "schedule", cron: "0 3 * * 1-5", timezone: "Europe/Berlin" },
      });
      const s = yield* HtmlScene.make(AutomationFormNoDeps, { automation });
      s.loaded("secrets", secrets)
        .expect(HtmlLocator.role("radio", { name: "Cron" }))
        .toHaveAttribute("aria-checked", "true")
        .expect(label("Cron expression"))
        .toHaveValue("0 3 * * 1-5")
        .expect(label("Timezone"))
        .toHaveValue("Europe/Berlin")
        .type(label("Cron expression"), "bad")
        .expect(Locator.attr("data-slot", "schedule-preview-error"))
        .toHaveText(/^Invalid schedule: /)
        .type(label("Cron expression"), "15 4 * * 1-5")
        .click(HtmlLocator.role("button", { name: "Save automation" }))
        .expectExact(
          SaveAutomation.make({
            id: automation.id,
            input: {
              ...base,
              name: automation.name,
              repo: automation.repo,
              env: [{ key: "NODE_ENV", value: "production" }],
              trigger: { kind: "schedule", cron: "15 4 * * 1-5", timezone: "Europe/Berlin" },
            },
          }),
        )
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );

  it.effect("names a new automation after its repository until it is given a name", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.expect(status)
        .toHaveText("Still needs a repository and a name.")
        .type(label("Repository"), "git@github.com:acme/api.git")
        .expect(label("Name"))
        .toHaveValue("api")
        .expect(status)
        .toHaveText("Ready to create.")
        .type(label("Name"), "Deploy api")
        .type(label("Repository"), "git@github.com:acme/web.git")
        .expect(label("Name"))
        .toHaveValue("Deploy api");
    }),
  );

  it.effect("does not rename the automation it edits with its repository", () =>
    Effect.gen(function* () {
      const automation = testAutomation({ name: "nightly", repo: "/repos/nightly" });
      const s = yield* HtmlScene.make(AutomationFormNoDeps, { automation });
      s.loaded("secrets", secrets)
        .type(label("Repository"), "/repos/other")
        .expect(label("Name"))
        .toHaveValue("nightly");
    }),
  );

  it.effect("creates a secret in place and puts it where it was asked for", () =>
    Effect.gen(function* () {
      const created = testSecret({ id: "sec_00000000000000000000000009", name: "HOOK_TOKEN" });
      const s = yield* createScene;
      s.type(label("Repository"), "examples/hello-auto")
        .change(label("Token secret"), "+")
        .expect(label("Token secret"))
        .toHaveValue("")
        .childEmit(NewSecretForm, "tokenSecret", NewSecretFormEvents.Created({ secret: created }))
        .expect(label("Token secret"))
        .toHaveValue("HOOK_TOKEN")
        .expect(label("Repository"))
        .toHaveValue("examples/hello-auto")
        .change(addSecret, "+")
        .childEmit(NewSecretForm, "bindings", NewSecretFormEvents.Created({ secret: created }))
        .expect(HtmlLocator.role("textbox", { name: "Env name for HOOK_TOKEN" }))
        .toExist();
    }),
  );

  it.effect("previews the automation.json and the command that applies it", () =>
    Effect.gen(function* () {
      const s = yield* createScene;
      s.type(label("Repository"), "examples/hello-auto")
        .type(label("Workflow folder"), ".auto/docs")
        .childEmit(
          Tabs,
          "preview",
          TabsEvents.Selected({ value: "spec", activationDirection: "right" }),
        )
        .expect(HtmlLocator.role("group", { name: "automation.json" }))
        .toHaveText(/"autoDir": ".auto\/docs"/)
        .childEmit(
          Tabs,
          "preview",
          TabsEvents.Selected({ value: "cli", activationDirection: "right" }),
        )
        .expect(HtmlLocator.role("group", { name: "apply command" }))
        .toHaveText(/auto automations apply -f .auto\/docs\/automation.json/);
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
        .expect(HtmlLocator.role("textbox", { name: "Env name for GH_TOKEN" }))
        .toExist()
        // Stored as an empty list, which matches nothing: the form says so and keeps it.
        .expect(label("Environments"))
        .toHaveValue("")
        .expect(HtmlLocator.role("button", { name: "Match any environment" }))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Match any project" }))
        .toBeAbsent()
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
        .resolve(
          SaveAutomation,
          AutomationFormMessage.SucceededSaveAutomation({ automation: stored }),
        )
        .emitted(AutomationFormEvents.Saved({ automation: stored }));
    }),
  );
});
