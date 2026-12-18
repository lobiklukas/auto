/** The deliveries page's Commands, each answered with a `DeliveriesMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { AutomationId, DeliveryId } from "../../../domain/Ids.ts";
import { DeliveriesMessage } from "./DeliveriesModel.ts";

/** The automations, for the filter and to name each delivery's automation. */
export class LoadDeliveryAutomations extends Command.Service<LoadDeliveryAutomations>()(
  "auto/deliveries/LoadDeliveryAutomations",
  { success: DeliveriesMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listAutomations().pipe(
          Effect.match({
            onSuccess: (automations) => DeliveriesMessage.SucceededLoadAutomations({ automations }),
            onFailure: (error) =>
              DeliveriesMessage.FailedLoadAutomations({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadDeliveries extends Command.Service<LoadDeliveries>()(
  "auto/deliveries/LoadDeliveries",
  { args: { automationId: Schema.NullOr(AutomationId) }, success: DeliveriesMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.listDeliveries(automationId === null ? {} : { automationId }).pipe(
          Effect.match({
            onSuccess: (deliveries) =>
              DeliveriesMessage.SucceededLoadDeliveries({ automationId, deliveries }),
            onFailure: (error) => DeliveriesMessage.FailedLoadDeliveries({ reason: error.message }),
          }),
        );
    }),
  );
}

/** A delivery and the run it queued, if any. */
export class LoadDelivery extends Command.Service<LoadDelivery>()("auto/deliveries/LoadDelivery", {
  args: { id: DeliveryId },
  success: DeliveriesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.getDelivery(id).pipe(
          Effect.flatMap((delivery) =>
            delivery.runId === null
              ? Effect.succeed(DeliveriesMessage.SucceededLoadDelivery({ delivery, run: null }))
              : client
                  .getRun(delivery.runId)
                  .pipe(
                    Effect.map((run) => DeliveriesMessage.SucceededLoadDelivery({ delivery, run })),
                  ),
          ),
          Effect.catch((error) =>
            Effect.succeed(DeliveriesMessage.FailedLoadDelivery({ reason: error.message })),
          ),
        );
    }),
  );
}

export class ReplayDelivery extends Command.Service<ReplayDelivery>()(
  "auto/deliveries/ReplayDelivery",
  { args: { id: DeliveryId }, success: DeliveriesMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.replayDelivery(id).pipe(
          Effect.match({
            onSuccess: (delivery) => DeliveriesMessage.SucceededReplay({ delivery }),
            onFailure: (error) => DeliveriesMessage.FailedReplay({ reason: error.message }),
          }),
        );
    }),
  );
}
