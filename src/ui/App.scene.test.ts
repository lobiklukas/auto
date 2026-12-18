import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { RunId } from "../domain/Ids.ts";
import { AppNoDeps } from "./App.ts";
import { AppMessage } from "./AppModel.ts";
import {
  CancelRun,
  CreateAutomation,
  LoadAutomations,
  LoadRunDetail,
  LoadRuns,
  RetryRun,
  TriggerRun,
} from "./commands.ts";
import { testAutomation, testDelivery, testLogChunk, testRun } from "../domain/testing.ts";

const automation = testAutomation();
const createButton = HtmlLocator.role("button", { name: "Create automation" });
const pollKey = (id: RunId) => Subscription.keyOf("poll-run", id);

/** A scene past the initial loads, showing `automation` and `runs`. */
const loadedScene = (runs: ReadonlyArray<ReturnType<typeof testRun>> = []) =>
  Effect.map(HtmlScene.make(AppNoDeps, {}), (s) =>
    s
      .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs }))
      .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [automation] })),
  );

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
        .expect(Locator.text("default branch · concurrency 1 · 3 attempts · dedupe active"))
        .toExist()
        .expect(Locator.text(`POST /hooks/${automation.id}`))
        .toExist();
    }),
  );

  it.effect("shows validation errors when the create form is submitted empty or out of range", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [] }))
        .type(HtmlLocator.label("Concurrency"), "0")
        .click(createButton)
        .expect(Locator.text("Name is required"))
        .toExist()
        .expect(Locator.text("Repository is required"))
        .toExist()
        .expect(Locator.text("Use a whole number from 1 to 32"))
        .toExist()
        .expect(HtmlLocator.label("Name"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(HtmlLocator.label("Name"))
        .toHaveAttribute("aria-describedby", "automation-name-description")
        .expectNone();
    }),
  );

  it.effect("creates an automation with its policy and env vars, then refreshes the list", () =>
    Effect.gen(function* () {
      const created = testAutomation({
        id: "aut_00000000000000000000000001",
        name: "Deploy docs",
        repo: "https://example.com/docs.git",
      });
      const s = yield* HtmlScene.make(AppNoDeps, {});
      s.resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [] }))
        .type(HtmlLocator.label("Name"), "Deploy docs")
        .type(HtmlLocator.label("Repository"), "https://example.com/docs.git")
        .type(HtmlLocator.label("Branch or commit"), "main")
        .type(HtmlLocator.label("Concurrency"), "2")
        .change(HtmlLocator.label("Deduplicate"), "none")
        .click(HtmlLocator.role("button", { name: "Add variable" }))
        .type(HtmlLocator.role("textbox", { name: "Variable 1 key" }), "TOKEN")
        .type(HtmlLocator.role("textbox", { name: "Variable 1 value" }), "secret")
        .click(createButton)
        .expectExact(
          CreateAutomation.make({
            input: {
              name: "Deploy docs",
              repo: "https://example.com/docs.git",
              ref: "main",
              autoDir: ".auto",
              env: [{ key: "TOKEN", value: "secret" }],
              concurrency: 2,
              maxAttempts: 3,
              dedupe: "none",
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

  it.effect("queues a run, then polls its status and logs until it is finished", () =>
    Effect.gen(function* () {
      const queued = testRun({ status: "queued" });
      const running = testRun({ status: "running" });
      const succeeded = testRun({ status: "succeeded" });
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Run now" }))
        .expectExact(TriggerRun.make({ automationId: automation.id }))
        .expect(HtmlLocator.role("button", { name: "Queueing…" }))
        .toBeDisabled()
        .resolve(
          TriggerRun,
          AppMessage.SucceededTriggerRun({
            response: { delivery: testDelivery(queued), run: queued },
          }),
        )
        .expectExact(LoadRuns.make({ automationId: null }))
        .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [queued] }))
        .expect(Locator.text("Run queued."))
        .toExist()
        .expect(Locator.text("Waiting for output…"))
        .toExist();
      expect(s.subscriptions).toEqual([pollKey(queued.id)]);

      s.subscription(pollKey(queued.id), AppMessage.TickedRunPoll())
        .expectExact(LoadRunDetail.make({ id: queued.id, after: 0 }))
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run: running,
            logs: { chunks: [testLogChunk(1, "run: hello\n", "system")], lastSeq: 1, done: false },
          }),
        )
        .expect(Locator.text("run: hello"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Cancel" }))
        .toExist()
        .subscription(pollKey(queued.id), AppMessage.TickedRunPoll())
        .expectExact(LoadRunDetail.make({ id: queued.id, after: 1 }))
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run: succeeded,
            logs: { chunks: [testLogChunk(2, "hola, auto!\n")], lastSeq: 2, done: true },
          }),
        )
        .expect(Locator.text("hola, auto!"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Retry" }))
        .toExist();
      expect(s.subscriptions).toEqual([]);
    }),
  );

  it.effect("shows a selected run's logs by stream, its error and its event", () =>
    Effect.gen(function* () {
      const failed = testRun({
        status: "failed",
        exitCode: 1,
        error: "workflow exited with code 1",
      });
      const s = yield* loadedScene([failed]);
      s.click(HtmlLocator.role("button", { name: /Nightly build/ }))
        .expectExact(LoadRunDetail.make({ id: failed.id, after: 0 }))
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run: failed,
            logs: {
              chunks: [
                testLogChunk(1, "hello from workflow\n"),
                testLogChunk(2, "boom\n", "stderr"),
              ],
              lastSeq: 2,
              done: true,
            },
          }),
        )
        .expect(HtmlLocator.role("heading", { name: "Run detail" }))
        .toExist()
        .expect(Locator.text("hello from workflow"))
        .toExist()
        .expect(Locator.text("boom"))
        .toHaveAttribute("data-stream", "stderr")
        .expect(Locator.text("workflow exited with code 1"))
        .toExist()
        .expect(Locator.text('"name": "auto"'))
        .toExist()
        .expect(Locator.text("1 of 3"))
        .toExist()
        .expect(Locator.text("1.25 s"))
        .toExist();
      expect(s.subscriptions).toEqual([]);
    }),
  );

  it.effect("cancels a running run", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const s = yield* loadedScene([running]);
      s.click(HtmlLocator.role("button", { name: /Nightly build/ }))
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run: running,
            logs: { chunks: [], lastSeq: 0, done: false },
          }),
        )
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .expectExact(CancelRun.make({ id: running.id }))
        .resolve(
          CancelRun,
          AppMessage.SucceededCancelRun({
            run: testRun({ status: "running", cancelRequested: true }),
          }),
        )
        .expect(Locator.text("Cancel requested."))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Cancelling…" }))
        .toBeDisabled();
    }),
  );

  it.effect("retries a finished run and selects the new one", () =>
    Effect.gen(function* () {
      const failed = testRun({ status: "failed", exitCode: 1 });
      const retried = testRun({ id: "run_00000000000000000000000001", status: "queued" });
      const s = yield* loadedScene([failed]);
      s.click(HtmlLocator.role("button", { name: /Nightly build/ }))
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run: failed,
            logs: { chunks: [], lastSeq: 0, done: true },
          }),
        )
        .click(HtmlLocator.role("button", { name: "Retry" }))
        .expectExact(RetryRun.make({ id: failed.id }))
        .resolve(RetryRun, AppMessage.SucceededRetryRun({ run: retried }))
        .expectExact(LoadRuns.make({ automationId: null }))
        .resolve(
          LoadRuns,
          AppMessage.SucceededLoadRuns({ automationId: null, runs: [retried, failed] }),
        )
        .expect(Locator.text("Retry queued."))
        .toExist()
        .expect(Locator.text(retried.id))
        .toExist();
      expect(s.subscriptions).toEqual([pollKey(retried.id)]);
    }),
  );
});
