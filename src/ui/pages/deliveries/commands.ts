/** The deliveries page's one write: a replay, answered with a `DeliveriesMessage`. */
import { Effect } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { DeliveryId } from "../../../domain/Ids.ts";
import { DeliveriesTag } from "../../deliveries/ListDeliveries.ts";
import { RunsTag } from "../../runs/ListRuns.ts";
import { DeliveriesMessage } from "./DeliveriesModel.ts";

export class ReplayDelivery extends Command.Service<ReplayDelivery>()(
  "auto/deliveries/ReplayDelivery",
  {
    args: { id: DeliveryId },
    success: DeliveriesMessage,
    invalidates: () => [DeliveriesTag, RunsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.replayDelivery(id).pipe(
          Effect.match({
            onSuccess: (delivery) => DeliveriesMessage.SucceededReplay({ delivery }),
            onFailure: (error) => DeliveriesMessage.FailedReplay({ id, reason: error.message }),
          }),
        );
    }),
  );
}
