/**
 * "Run now" for one automation: an event (JSON) and an optional dedupe key,
 * queued as a manual run past the trigger's verification and filters
 * (`POST /api/automations/:id/runs`), so it works for every trigger kind.
 */
import { Effect, Result, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { fieldDescriptionId, inputClass } from "@/components/ui/input";
import { AutoClient } from "../../../client/AutoClient.ts";
import { Automation } from "../../../domain/Automation.ts";
import {
  DedupeKey,
  HookResponse,
  MAX_DEDUPE_KEY_CHARS,
  ManualRunInput,
} from "../../../domain/Delivery.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { DeliveriesTag } from "../../deliveries/ListDeliveries.ts";
import { RunsTag } from "../../runs/ListRuns.ts";

export const RunNowFormMessage = UiSchema.TaggedEnum({
  UpdatedEvent: { value: Schema.String },
  UpdatedDedupeKey: { value: Schema.String },
  SubmittedRunNow: {},
  ClickedCancel: {},
  SucceededRunAutomation: { response: HookResponse },
  FailedRunAutomation: { reason: Schema.String },
});
export type RunNowFormMessage = typeof RunNowFormMessage.Type;

export const RunNowFormEvents = UiSchema.TaggedEnum({
  Queued: { response: HookResponse },
  Closed: {},
});

export class RunAutomation extends Command.Service<RunAutomation>()("auto/RunAutomation", {
  args: { automationId: AutomationId, input: ManualRunInput },
  success: RunNowFormMessage,
  invalidates: () => [RunsTag, DeliveriesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId, input }) =>
        client.runAutomation(automationId, input).pipe(
          Effect.match({
            onSuccess: (response) => RunNowFormMessage.SucceededRunAutomation({ response }),
            onFailure: (error) => RunNowFormMessage.FailedRunAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

const JsonText = Schema.fromJsonString(Schema.Unknown);

/** The manual run the form describes, or what is wrong with it. */
export const manualRunOf = (
  eventText: string,
  dedupeKeyText: string,
): Result.Result<ManualRunInput, string> =>
  Result.gen(function* () {
    const event = yield* Schema.decodeUnknownResult(JsonText)(eventText).pipe(
      Result.mapError(() => "The event must be JSON, e.g. {}."),
    );
    if (dedupeKeyText.trim() === "") return { event };
    const dedupeKey = yield* Schema.decodeUnknownResult(DedupeKey)(dedupeKeyText).pipe(
      Result.mapError(() => `A dedupe key is at most ${MAX_DEDUPE_KEY_CHARS} characters.`),
    );
    return { event, dedupeKey };
  });

/** The form as defined, requiring its Command. Tests resolve it by hand. */
export const RunNowFormNoDeps = Html.component({
  name: "RunNowForm",
  props: Schema.Struct({ automation: Automation }),
  model: Schema.Struct({
    event: Schema.String,
    dedupeKey: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: RunNowFormMessage,
  events: RunNowFormEvents,
}).make({
  init: () => ({ event: "{}", dedupeKey: "", error: null }),
  update: {
    UpdatedEvent: ($, { value }) => $.evolve({ event: value, error: null }),
    UpdatedDedupeKey: ($, { value }) => $.evolve({ dedupeKey: value, error: null }),
    SubmittedRunNow: ($) =>
      Result.match(manualRunOf($.model.event, $.model.dedupeKey), {
        onFailure: (error) => $.evolve({ error }),
        onSuccess: (input) =>
          $.evolve({ error: null }).run(
            RunAutomation.make({ automationId: $.props.automation.id, input }),
          ),
      }),
    ClickedCancel: ($) => $.emit(RunNowFormEvents.Closed()),
    SucceededRunAutomation: ($, { response }) => $.emit(RunNowFormEvents.Queued({ response })),
    FailedRunAutomation: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const { automation } = h.props;
    const eventId = `run-now-event-${automation.id}`;
    const keyId = `run-now-dedupe-key-${automation.id}`;
    const queueing = h.isRunning(RunAutomation);
    return h.form
      .attr("aria-label", `Run ${automation.name} now`)
      .attr("novalidate", "")
      .class("flex flex-col gap-3 rounded-lg bg-muted/60 p-3")
      .on("submit", RunNowFormMessage.SubmittedRunNow())
      .children(
        h.div.class("flex flex-col gap-1.5").children(
          h.label.attr("for", eventId).class("text-sm font-medium").children("Event (JSON)"),
          h.textarea
            .id(eventId)
            .class(`${inputClass} h-24 py-2 font-mono text-xs`)
            .attr("aria-describedby", fieldDescriptionId(eventId))
            .value(model.event)
            .on("input", ({ value }) => RunNowFormMessage.UpdatedEvent({ value })),
          h.p
            .id(fieldDescriptionId(eventId))
            .class("text-xs text-muted-foreground")
            .children(
              "The run's AUTO_EVENT as is: the trigger's verification and filters are skipped.",
            ),
        ),
        h.div.class("flex flex-col gap-1.5").children(
          h.label.attr("for", keyId).class("text-sm font-medium").children("Dedupe key"),
          h.input
            .id(keyId)
            .class(inputClass)
            .attrs({
              placeholder: automation.trigger.kind === "sentry" ? "sentry:<issue id>" : "",
              "aria-describedby": fieldDescriptionId(keyId),
            })
            .value(model.dedupeKey)
            .on("input", ({ value }) => RunNowFormMessage.UpdatedDedupeKey({ value })),
          h.p
            .id(fieldDescriptionId(keyId))
            .class("text-xs text-muted-foreground")
            .children(
              `Optional: a run already going with this key is reused (dedupe ${automation.dedupe}).`,
            ),
        ),
        model.error !== null &&
          h.p.attr("role", "alert").class("text-sm text-destructive").children(model.error),
        h.div.class("flex gap-2").children(
          Button(h, { size: "sm", props: { type: "submit", disabled: queueing } }).children(
            queueing ? "Queueing…" : "Queue run",
          ),
          Button(h, {
            variant: "ghost",
            size: "sm",
            props: { type: "button" },
            onPress: RunNowFormMessage.ClickedCancel(),
          }).children("Cancel"),
        ),
      );
  },
});

/** The form with its Command provided; it needs `AutoClient`. */
export const RunNowForm = RunNowFormNoDeps.pipe(Component.provide(RunAutomation.layer));
