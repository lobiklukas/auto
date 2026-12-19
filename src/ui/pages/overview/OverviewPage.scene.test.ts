import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { Run, RunStatus } from "../../../domain/Run.ts";
import { testAutomation, testRun } from "../../../domain/testing.ts";
import { OverviewPageNoDeps } from "./OverviewPage.ts";

const nightly = testAutomation();
const deploy = testAutomation({ id: "aut_00000000000000000000000001", name: "Deploy" });
const paused = testAutomation({
  id: "aut_00000000000000000000000002",
  name: "Paused sync",
  enabled: false,
});
const fresh = testAutomation({ id: "aut_00000000000000000000000003", name: "Fresh hook" });

/** A run of `automation` with the `n`th id; newest first, as the API lists them. */
const runOf = (automation: Automation, n: number, status: RunStatus): Run => ({
  ...testRun({ id: `run_${String(n).padStart(26, "0")}`, status }),
  automationId: automation.id,
});

const stat = (label: string) => Locator.attr("data-stat", label);

describe("OverviewPage", () => {
  it.effect("counts the newest runs by status, with the success rate over the finished ones", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.expect(HtmlLocator.role("heading", { level: 1, name: "Overview" }))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "New automation" }))
        .toHaveAttribute("href", "/automations/new")
        .expect(Locator.text("Loading runs…"))
        .toExist()
        .loaded("automations", [nightly])
        .loaded("runs", [
          runOf(nightly, 1, "running"),
          runOf(nightly, 2, "queued"),
          runOf(nightly, 3, "succeeded"),
          runOf(nightly, 4, "failed"),
          runOf(nightly, 5, "interrupted"),
          runOf(nightly, 6, "succeeded"),
          runOf(nightly, 7, "cancelled"),
        ])
        .expect(stat("Running now"))
        .toHaveText(/Running now\s*1\s*all 7 runs/)
        .expect(stat("Running now"))
        .toHaveAttribute("href", "/runs?status=running")
        .expect(stat("Queued"))
        .toHaveText(/Queued\s*1/)
        .expect(stat("Failed"))
        .toHaveText(/Failed\s*2\s*Failed or interrupted · all 7 runs/)
        .expect(stat("Failed"))
        .toHaveAttribute("href", "/runs?status=failed")
        .expect(stat("Success rate"))
        .toHaveText(/Success rate\s*40%\s*2 of 5 finished · all 7 runs/)
        .expect(HtmlLocator.role("table", { name: "Recent runs" }))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "View all runs" }))
        .toHaveAttribute("href", "/runs");
    }),
  );

  it.effect("lists the automations that failed last, are disabled or never ran", () =>
    Effect.gen(function* () {
      const failed = runOf(nightly, 1, "failed");
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.loaded("automations", [fresh, paused, nightly, deploy])
        .loaded("runs", [failed, runOf(deploy, 2, "succeeded"), runOf(nightly, 3, "succeeded")])
        .expect(HtmlLocator.role("list", { name: "Automations needing attention" }))
        .toExist()
        .expect(Locator.attr("data-attention"))
        .toHaveCount(3)
        .expect(Locator.attr("data-attention", "LastRunFailed"))
        .toHaveText(/Nightly build\s*Last run failed · Jan 1 00:00:01\s*View run/)
        .expect(HtmlLocator.role("link", { name: "View run of Nightly build" }))
        .toHaveAttribute("href", `/runs/${failed.id}`)
        .expect(Locator.attr("data-attention", "Disabled"))
        .toHaveText(/Paused sync\s*Disabled/)
        .expect(Locator.attr("data-attention", "NoRuns"))
        .toHaveText(/Fresh hook\s*No runs yet/)
        .expect(
          HtmlLocator.role("link", { name: "Fresh hook" }).pipe(
            Locator.inside(HtmlLocator.role("list")),
          ),
        )
        .toHaveAttribute("href", `/automations/${fresh.id}`)
        .expect(Locator.text("All clear"))
        .toBeAbsent();
    }),
  );

  it.effect("says all clear when every automation is enabled and its last run passed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.loaded("automations", [nightly])
        // An older failure does not count: the last run passed.
        .loaded("runs", [runOf(nightly, 1, "succeeded"), runOf(nightly, 2, "failed")])
        .expect(Locator.text("All clear"))
        .toExist()
        .expect(Locator.attr("data-attention"))
        .toBeAbsent();
    }),
  );

  it.effect("shows each automation's health: last status, repo, run strip and success rate", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.loaded("automations", [nightly, fresh])
        .loaded("runs", [
          runOf(nightly, 1, "failed"),
          runOf(nightly, 2, "succeeded"),
          runOf(nightly, 3, "succeeded"),
          runOf(nightly, 4, "succeeded"),
        ])
        .expect(HtmlLocator.role("table", { name: "Automations health" }))
        .toExist()
        .expect(
          Locator.inside(
            HtmlLocator.role("table", { name: "Automations health" }),
            HtmlLocator.role("row", { name: /Nightly build/ }),
          ),
        )
        .toHaveText(/Failed\s*Nightly build\s*\/repos\/nightly.*75%\s*Dec 31 23:59:59/)
        .expect(HtmlLocator.role("group", { name: "Last 4 runs" }))
        .toExist()
        .expect(HtmlLocator.role("group", { name: "No runs yet" }))
        .toExist()
        .expect(
          Locator.inside(
            HtmlLocator.role("table", { name: "Automations health" }),
            HtmlLocator.role("row", { name: /Fresh hook/ }),
          ),
        )
        .toHaveText(/No runs\s*Fresh hook.*—\s*—/);
    }),
  );

  it.effect("says when the runs or the automations can't be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.loadFailed(
        "automations",
        new AutoClientError({ message: "server down", status: 503, code: "Unavailable" }),
      )
        .loadFailed(
          "runs",
          new AutoClientError({ message: "server down", status: 503, code: "Unavailable" }),
        )
        .expect(Locator.text("Couldn't read the runs: server down"))
        .toExist()
        .expect(Locator.text("Couldn't read the automations: server down"))
        .toExist();
    }),
  );

  it.effect("invites a first automation when there is none", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, {});
      s.loaded("automations", [])
        .loaded("runs", [])
        .expect(Locator.text("No automations yet"))
        .toExist()
        .expect(Locator.text("No runs yet"))
        .toExist()
        .expect(Locator.text("All clear"))
        .toExist()
        .expect(stat("Success rate"))
        .toHaveText(/Success rate\s*—\s*0 of 0 finished · all 0 runs/);
    }),
  );
});
