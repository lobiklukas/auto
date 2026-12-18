import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { RunId } from "../../../domain/Ids.ts";
import { testAutomation, testDelivery, testLogChunk, testRun } from "../../../domain/testing.ts";
import {
  CancelRun,
  DeleteAutomation,
  LoadAutomations,
  LoadRunDetail,
  LoadRuns,
  RetryRun,
  TriggerRun,
} from "./commands.ts";
import { OverviewMessage as AppMessage } from "./OverviewModel.ts";
import { OverviewPageNoDeps } from "./OverviewPage.ts";

const automation = testAutomation();
const pollKey = (id: RunId) => Subscription.keyOf("poll-run", id);

/** A scene past the initial loads, showing `automation` and `runs`. */
const loadedScene = (runs: ReadonlyArray<ReturnType<typeof testRun>> = []) =>
  Effect.map(HtmlScene.make(OverviewPageNoDeps, { initialRunId: null }), (s) =>
    s
      .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs }))
      .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [automation] })),
  );

describe("OverviewPage", () => {
  it.effect("runs its initial load Commands and renders automations", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, { initialRunId: null });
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

  it.effect("links each automation to its edit form and its deliveries, and deletes it", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.expect(HtmlLocator.role("link", { name: "New automation" }))
        .toHaveAttribute("href", "/automations/new")
        .expect(HtmlLocator.role("link", { name: "Edit Nightly build" }))
        .toHaveAttribute("href", `/automations/${automation.id}/edit`)
        .expect(HtmlLocator.role("link", { name: "Deliveries of Nightly build" }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}`)
        .click(HtmlLocator.role("button", { name: "Delete" }))
        .expectExact(DeleteAutomation.make({ id: automation.id }))
        .resolve(DeleteAutomation, AppMessage.SucceededDeleteAutomation({ id: automation.id }))
        .expectExact(LoadAutomations.make(), LoadRuns.make({ automationId: null }))
        .resolve(LoadAutomations, AppMessage.SucceededLoadAutomations({ automations: [] }))
        .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [] }))
        .expect(Locator.text("Automation deleted."))
        .toExist()
        .expect(Locator.text("No automations yet"))
        .toExist();
    }),
  );

  it.effect("selects the run the page was opened with", () =>
    Effect.gen(function* () {
      const run = testRun({ status: "succeeded" });
      const s = yield* HtmlScene.make(OverviewPageNoDeps, { initialRunId: run.id });
      s.expectExact(
        LoadAutomations.make(),
        LoadRuns.make({ automationId: null }),
        LoadRunDetail.make({ id: run.id, after: 0 }),
      )
        .resolve(LoadRuns, AppMessage.SucceededLoadRuns({ automationId: null, runs: [run] }))
        .resolve(
          LoadAutomations,
          AppMessage.SucceededLoadAutomations({ automations: [automation] }),
        )
        .resolve(
          LoadRunDetail,
          AppMessage.SucceededLoadRunDetail({
            run,
            logs: { chunks: [testLogChunk(1, "hola, auto!\n")], lastSeq: 1, done: true },
          }),
        )
        .expect(Locator.text("hola, auto!"))
        .toExist();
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
