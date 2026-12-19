import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { DeliveryId } from "../../../domain/Ids.ts";
import type { Run } from "../../../domain/Run.ts";
import { testAutomation, testLogChunk, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { CancelRun, CopyText, RetryRun } from "./commands.ts";
import { RunPageNoDeps } from "./RunPage.ts";
import { RunMessage } from "./RunModel.ts";

const automation = testAutomation();

const followed = (run: Run, logs: FollowedRun["logs"] = [], done = true): FollowedRun => ({
  run,
  logs,
  done,
});

/** A scene of `run`'s page past the automations' load. */
const sceneOf = (run: Run) =>
  Effect.map(HtmlScene.make(RunPageNoDeps, { id: run.id }), (s) =>
    s.loaded("automations", [automation]),
  );

describe("RunPage", () => {
  it.effect("shows the run's automation, facts, logs by stream, error and event", () =>
    Effect.gen(function* () {
      const failed: Run = {
        ...testRun({ status: "failed", exitCode: 1, error: "workflow exited with code 1" }),
        deliveryId: DeliveryId.make("dlv_00000000000000000000000000"),
      };
      const s = yield* sceneOf(failed);
      s.expect(Locator.text("Loading run…"))
        .toExist()
        .loaded(
          "run",
          followed(failed, [
            testLogChunk(1, "hello from workflow\n"),
            testLogChunk(2, "boom\n", "stderr"),
          ]),
        )
        .expect(HtmlLocator.role("heading", { level: 1, name: "Nightly build" }))
        .toExist()
        .expect(
          Locator.inside(
            HtmlLocator.role("heading", { level: 1 }),
            HtmlLocator.role("link", { name: "Nightly build" }),
          ),
        )
        .toHaveAttribute("href", `/automations/${automation.id}`)
        .expect(Locator.attr("data-status", "failed"))
        .toHaveText("Failed")
        .expect(Locator.text(failed.id))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "dlv_000000…0000" }))
        .toHaveAttribute("href", `/deliveries?delivery=${failed.deliveryId}`)
        .expect(Locator.text("1 of 3"))
        .toExist()
        .expect(Locator.text("1.25 s"))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "Logs" }))
        .toExist()
        .expect(Locator.text("2 lines"))
        .toExist()
        .expect(Locator.text("hello from workflow"))
        .toHaveAttribute("data-stream", "stdout")
        .expect(Locator.text("boom"))
        .toHaveAttribute("data-stream", "stderr")
        .expect(Locator.text("workflow exited with code 1"))
        .toExist()
        .expect(HtmlLocator.label("event"))
        .toHaveText(/"name": "auto"/)
        .expect(HtmlLocator.role("button", { name: "Retry" }))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Cancel" }))
        .toBeAbsent();
    }),
  );

  it.effect("shows the structured result when present and hides the section when null", () =>
    Effect.gen(function* () {
      const withResult = testRun({ status: "succeeded", result: { ok: true } });
      const shown = yield* sceneOf(withResult);
      shown
        .loaded("run", followed(withResult))
        .expect(HtmlLocator.role("heading", { name: "Result" }))
        .toExist()
        .expect(Locator.text("result.json"))
        .toExist()
        .expect(HtmlLocator.label("result"))
        .toHaveText(/\{ "ok": true \}/);

      const without = testRun({ status: "succeeded" });
      const hidden = yield* sceneOf(without);
      hidden
        .loaded("run", followed(without))
        .expect(HtmlLocator.role("heading", { name: "Result" }))
        .toBeAbsent()
        .expect(HtmlLocator.label("result"))
        .toBeAbsent();
    }),
  );

  it.effect("streams a running run's logs and cancels it", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const requested = testRun({ status: "running", cancelRequested: true });
      const s = yield* sceneOf(running);
      s.loaded("run", followed(running, [], false))
        .expect(HtmlLocator.role("heading", { name: "Logs (live)" }))
        .toExist()
        .expect(Locator.text("streaming"))
        .toExist()
        .expect(Locator.text("Waiting for output…"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .expectExact(CancelRun.make({ id: running.id }))
        .expect(HtmlLocator.role("button", { name: "Cancelling…" }))
        .toBeDisabled()
        .resolve(CancelRun, RunMessage.SucceededCancel({ run: requested }))
        .sent(
          ToastProvider,
          toast.success({ id: `cancel-${running.id}`, title: "Cancel requested" }),
        )
        .loaded("run", followed(requested, [testLogChunk(1, "stopping\n")], false))
        .expect(HtmlLocator.role("button", { name: "Cancelling…" }))
        .toBeDisabled()
        .expect(Locator.text("stopping"))
        .toExist();
    }),
  );

  it.effect("shows why a run could not be cancelled next to the action", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const s = yield* sceneOf(running);
      s.loaded("run", followed(running, [], false))
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .resolve(CancelRun, RunMessage.FailedCancel({ reason: "server down" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Couldn't cancel the run: server down")
        .expect(HtmlLocator.role("button", { name: "Cancel" }))
        .toBeDisabled(false);
    }),
  );

  it.effect("retries a finished run and opens the new one", () =>
    Effect.gen(function* () {
      const failed = testRun({ status: "failed", exitCode: 1 });
      const retried = testRun({ id: "run_00000000000000000000000001", status: "queued" });
      const s = yield* sceneOf(failed);
      s.loaded("run", followed(failed))
        .click(HtmlLocator.role("button", { name: "Retry" }))
        .expectExact(RetryRun.make({ id: failed.id }))
        .expect(HtmlLocator.role("button", { name: "Retrying…" }))
        .toBeDisabled()
        .resolve(RetryRun, RunMessage.SucceededRetry({ run: retried }))
        .sent(ToastProvider, toast.success({ id: `retry-${retried.id}`, title: "Retry queued" }))
        .expectExact(
          Router.push(AppRoute, AppRoute.Run({ params: { id: retried.id } })).pipe(Command.asNoop),
        )
        .resolve(Router.Push, "navigated");
    }),
  );

  it.effect("copies the run id and the logs, and wraps the lines on demand", () =>
    Effect.gen(function* () {
      const run = testRun({ status: "succeeded" });
      const s = yield* sceneOf(run);
      s.loaded("run", followed(run, [testLogChunk(1, "one\n"), testLogChunk(2, "two\n")]))
        .click(HtmlLocator.role("button", { name: "Copy run id" }))
        .expectHas(CopyText.make({ text: run.id }))
        .resolve(CopyText, true)
        .sent(ToastProvider, toast.success({ id: "copied-run id", title: "Copied the run id" }))
        .click(HtmlLocator.role("button", { name: "Copy logs" }))
        .expectHas(CopyText.make({ text: "one\ntwo\n" }))
        .resolve(CopyText, false)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Couldn't copy the logs: the browser refused the clipboard.")
        .expect(HtmlLocator.role("button", { name: "Wrap lines" }))
        .toHaveAttribute("aria-pressed", "true")
        .click(HtmlLocator.role("button", { name: "Wrap lines" }))
        .expect(HtmlLocator.role("button", { name: "Wrap lines" }))
        .toHaveAttribute("aria-pressed", "false");
    }),
  );

  it.effect("says when the run can't be read", () =>
    Effect.gen(function* () {
      const run = testRun();
      const s = yield* sceneOf(run);
      s.loadFailed(
        "run",
        new AutoClientError({ message: "Run not found", status: 404, code: "NotFound" }),
      )
        .expect(HtmlLocator.role("heading", { level: 1, name: "Run" }))
        .toExist()
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Couldn't read this run: Run not found");
    }),
  );
});
