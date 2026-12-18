import { assert, describe, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import {
  manualRunOf,
  RunAutomation,
  RunNowFormEvents,
  RunNowFormMessage,
  RunNowFormNoDeps,
} from "./RunNowForm.ts";

const sentryAutomation = testAutomation({
  trigger: {
    kind: "sentry",
    clientSecret: "SENTRY_CLIENT_SECRET",
    authToken: "SENTRY_AUTH_TOKEN",
    filters: { on: ["created"] },
  },
});
const event = HtmlLocator.label("Event (JSON)");
const dedupeKey = HtmlLocator.label("Dedupe key");
const queue = HtmlLocator.role("button", { name: "Queue run" });

describe("manualRunOf", () => {
  it("reads the event as JSON, and a dedupe key only when one is typed", () => {
    assert.deepStrictEqual(
      manualRunOf('{"issue":"PAT-CM-C"}', "  "),
      Result.succeed({
        event: { issue: "PAT-CM-C" },
      }),
    );
    assert.deepStrictEqual(
      manualRunOf("[]", " sentry:1 "),
      Result.succeed({
        event: [],
        dedupeKey: "sentry:1",
      }),
    );
    assert.deepStrictEqual(manualRunOf("{", ""), Result.fail("The event must be JSON, e.g. {}."));
    assert.deepStrictEqual(
      manualRunOf("{}", "k".repeat(257)),
      Result.fail("dedupeKey must be at most 256 characters"),
    );
  });
});

describe("RunNowForm", () => {
  it.effect("queues a manual run of any trigger kind with the event and dedupe key typed", () =>
    Effect.gen(function* () {
      const run = testRun({ status: "queued" });
      const response = { delivery: testDelivery(run), run };
      const s = yield* HtmlScene.make(RunNowFormNoDeps, { automation: sentryAutomation });
      s.expect(event)
        .toHaveValue("{}")
        .expect(dedupeKey)
        .toHaveAttribute("placeholder", "sentry:<issue id>")
        .type(event, "{")
        .click(queue)
        .expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The event must be JSON, e.g. {}.")
        .type(event, '{"issue":"PAT-CM-C"}')
        .type(dedupeKey, "sentry:7904415565")
        .click(queue)
        .expectExact(
          RunAutomation.make({
            automationId: sentryAutomation.id,
            input: { event: { issue: "PAT-CM-C" }, dedupeKey: "sentry:7904415565" },
          }),
        )
        .expect(HtmlLocator.role("button", { name: "Queueing…" }))
        .toBeDisabled()
        .resolve(RunAutomation, RunNowFormMessage.SucceededRunAutomation({ response }))
        .emitted(RunNowFormEvents.Queued({ response }));
    }),
  );

  it.effect("shows why the server refused the run, and closes on Cancel", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunNowFormNoDeps, { automation: testAutomation() });
      s.click(queue)
        .expectExact(
          RunAutomation.make({ automationId: testAutomation().id, input: { event: {} } }),
        )
        .resolve(
          RunAutomation,
          RunNowFormMessage.FailedRunAutomation({ reason: "automation not found" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("automation not found")
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .emitted(RunNowFormEvents.RequestedClose());
    }),
  );
});
