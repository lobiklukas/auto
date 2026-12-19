/**
 * "Run now" for one automation: an event (JSON) and an optional dedupe key,
 * queued as a manual run past the trigger's verification and filters
 * (`POST /api/automations/:id/runs`), so it works for every trigger kind.
 */
import { Effect, Result, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fieldDescriptionId } from "@/lib/fields";
import { Icon } from "@/lib/icon";
import { PlayIcon } from "@/lib/icons";
import { AutoClient } from "../../../client/AutoClient.ts";
import { Automation } from "../../../domain/Automation.ts";
import { DedupeKey, HookResponse, ManualRunInput } from "../../../domain/Delivery.ts";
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
  RequestedClose: {},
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

const DEDUPE_PLACEHOLDER = {
  http: "",
  sentry: "sentry:<issue id>",
  schedule: "schedule:<scheduledFor>",
} as const satisfies Record<Automation["trigger"]["kind"], string>;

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
      Result.mapError((error) => error.message),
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
    ClickedCancel: ($) => $.emit(RunNowFormEvents.RequestedClose()),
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
      .class("flex flex-col gap-5")
      .on("submit", RunNowFormMessage.SubmittedRunNow())
      .children(
        FieldGroup(h, { class: "gap-5" }).children(
          Field(h).children(
            FieldLabel(h).attr("for", eventId).children("Event (JSON)"),
            Textarea(h, {
              class: "min-h-32 font-mono text-[13px] leading-relaxed",
              props: { value: model.event },
              onUpdate: ({ value }) => RunNowFormMessage.UpdatedEvent({ value }),
            }).attrs({
              id: eventId,
              spellcheck: "false",
              "aria-describedby": fieldDescriptionId(eventId),
            }),
            FieldDescription(h)
              .attr("id", fieldDescriptionId(eventId))
              .children(
                "The run's ",
                h.code.class("font-mono text-xs text-foreground").children("AUTO_EVENT"),
                " as is: the trigger's verification and filters are skipped.",
              ),
          ),
          Field(h).children(
            FieldLabel(h).attr("for", keyId).children("Dedupe key"),
            Input(h, {
              class: "font-mono text-[13px]",
              props: { value: model.dedupeKey },
              onUpdate: ({ value }) => RunNowFormMessage.UpdatedDedupeKey({ value }),
            }).attrs({
              id: keyId,
              spellcheck: "false",
              autocomplete: "off",
              placeholder: DEDUPE_PLACEHOLDER[automation.trigger.kind],
              "aria-describedby": fieldDescriptionId(keyId),
            }),
            FieldDescription(h)
              .attr("id", fieldDescriptionId(keyId))
              .children(
                `Optional: a run already going with this key is reused (dedupe ${automation.dedupe}).`,
              ),
          ),
        ),
        model.error !== null && ErrorAlert(h).children(model.error),
        h.div.class("flex items-center gap-2").children(
          Button(h, { props: { type: "submit", disabled: queueing } }).children(
            Icon(h, PlayIcon, { class: "size-3.5" }),
            queueing ? "Queueing…" : "Queue run",
          ),
          Button(h, {
            variant: "ghost",
            props: { type: "button" },
            onPress: RunNowFormMessage.ClickedCancel(),
          }).children("Cancel"),
        ),
      );
  },
});

/** The form with its Command provided; it needs `AutoClient`. */
export const RunNowForm = RunNowFormNoDeps.pipe(Component.provide(RunAutomation.layer));
