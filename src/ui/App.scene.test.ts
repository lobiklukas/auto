import { describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { Automation } from "../domain/Automation.ts";
import { Run } from "../domain/Run.ts";
import {
  AppMessage,
  AppNoDeps,
  CreateAutomation,
  LoadAutomations,
  LoadRun,
  LoadRuns,
  TriggerRun,
} from "./App.ts";

const automation = Schema.decodeUnknownSync(Automation)({
  id: "aut_00000000000000000000000000",
  name: "Nightly build",
  repo: "/repos/nightly",
  autoDir: ".auto",
  env: [{ key: "NODE_ENV", value: "production" }],
  createdAt: "2026-01-01T00:00:00.000Z",
});

const failedRun = Schema.decodeUnknownSync(Run)({
  id: "run_00000000000000000000000000",
  automationId: automation.id,
  status: "failed",
  event: { name: "auto" },
  stdout: "hello from workflow",
  stderr: "boom on stderr",
  exitCode: 1,
  error: "workflow exited with code 1",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.250Z",
});

const createButton = HtmlLocator.role("button", { name: "Create automation" });

describe("App", () => {
  it.effect("runs its initial load Commands and renders automations", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.expect(Locator.text("Loading automations…"))
        .toExist()
        .expectExact(LoadAutomations.make(), LoadRuns.make({ automationId: null }))
        .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(
          LoadAutomations,
          AppMessage.SucceededLoadAutomations({ automations: [automation] }),
        )
        .expect(Locator.text("Nightly build"))
        .toExist()
        .expect(Locator.text("NODE_ENV"))
        .toExist()
        .expect(Locator.text(`${automation.repo} · ${automation.autoDir}`))
        .toExist()
        .expect(Locator.text(`POST /hooks/${automation.id}`))
        .toExist();
    }),
  );

  it.effect("shows validation errors when the create form is submitted empty", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [] }))
        .click(createButton)
        .expect(Locator.text("Name is required"))
        .toExist()
        .expect(Locator.text("Repository is required"))
        .toExist()
        .expect(HtmlLocator.label("Name"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(HtmlLocator.label("Name"))
        .toHaveAttribute("aria-describedby", "automation-name-description")
        .expect(Locator.text("No automations yet"))
        .toExist()
        .expectNone();
    }),
  );

  it.effect("creates an automation with env vars and refreshes the list", () =>
    Effect.gen(function* () {
      const created = Schema.decodeUnknownSync(Automation)({
        id: "aut_00000000000000000000000001",
        name: "Deploy docs",
        repo: "https://example.com/docs.git",
        autoDir: ".auto",
        env: [{ key: "TOKEN", value: "secret" }],
        createdAt: "2026-01-01T00:00:05.000Z",
      });
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [] }))
        .type(HtmlLocator.label("Name"), "Deploy docs")
        .type(HtmlLocator.label("Repository"), "https://example.com/docs.git")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 key" }), "TOKEN")
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "secret")
        .click(createButton)
        .expectExact(
          CreateAutomation.make({
            input: {
              name: "Deploy docs",
              repo: "https://example.com/docs.git",
              autoDir: ".auto",
              env: [{ key: "TOKEN", value: "secret" }],
            },
          }),
        )
        .resolve(CreateAutomation, AppMessage.SucceededCreateAutomation({ automation: created }))
        .expectExact(LoadAutomations.make())
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [created] }))
        .expect(Locator.text("Deploy docs"))
        .toExist()
        .expect(HtmlLocator.label("Name"))
        .toHaveValue("");
    }),
  );

  it.effect("renders run detail when a run is selected", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [failedRun] }))
        .resolve(
          LoadAutomations,
          AppMessage.SucceededLoadAutomations({ automations: [automation] }),
        )
        .click(HtmlLocator.role("button", { name: /Nightly build/ }))
        .expectExact(LoadRun.make({ id: failedRun.id }))
        .resolve(LoadRun, AppMessage.SucceededLoadRun({ run: failedRun }))
        .expect(HtmlLocator.role("heading", { name: "Run detail" }))
        .toExist()
        .expect(Locator.text("hello from workflow"))
        .toExist()
        .expect(Locator.text("boom on stderr"))
        .toExist()
        .expect(Locator.text("workflow exited with code 1"))
        .toExist()
        .expect(Locator.text('"name": "auto"'))
        .toExist()
        .expect(Locator.text("1.25 s"))
        .toExist();
    }),
  );

  it.effect("triggers a run and refreshes the runs list", () =>
    Effect.gen(function* () {
      const succeededRun = Schema.decodeUnknownSync(Run)({
        id: "run_00000000000000000000000001",
        automationId: automation.id,
        status: "succeeded",
        event: { name: "auto" },
        stdout: "done",
        stderr: "",
        exitCode: 0,
        error: null,
        startedAt: "2026-01-01T00:01:00.000Z",
        finishedAt: "2026-01-01T00:01:00.500Z",
      });
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(
          LoadAutomations,
          AppMessage.SucceededLoadAutomations({ automations: [automation] }),
        )
        .click(HtmlLocator.role("button", { name: "Run now" }))
        .expectExact(TriggerRun.make({ automationId: automation.id }))
        .expect(HtmlLocator.role("button", { name: "Running…" }))
        .toBeDisabled()
        .resolve(TriggerRun, AppMessage.SucceededTriggerRun({ run: succeededRun }))
        .expectExact(LoadRuns.make({ automationId: null }))
        .resolve(
          LoadRuns,
          AppMessage.SucceededLoadRuns({ automationId: null, runs: [succeededRun] }),
        )
        .expect(Locator.text("Run finished: succeeded."))
        .toExist()
        .expect(Locator.text("done"))
        .toExist();
    }),
  );
});
