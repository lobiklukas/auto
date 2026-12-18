/** One delivery and the run it queued, read again every second while it is pending. */
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Delivery } from "../../domain/Delivery.ts";
import { DeliveryId } from "../../domain/Ids.ts";
import { Run } from "../../domain/Run.ts";
import { DeliveriesTag, PENDING_POLL } from "./ListDeliveries.ts";

export const DeliveryDetail = Schema.Struct({ delivery: Delivery, run: Schema.NullOr(Run) });
export type DeliveryDetail = typeof DeliveryDetail.Type;

export class GetDelivery extends Query.Service<GetDelivery>()("auto/GetDelivery", {
  args: { id: DeliveryId },
  success: DeliveryDetail,
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    result._tag === "Success" && result.value.delivery.status === "pending"
      ? PENDING_POLL
      : undefined,
  tags: [DeliveriesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return Effect.fn("GetDelivery")(function* ({ id }) {
        const delivery = yield* client.getDelivery(id);
        const run = delivery.runId === null ? null : yield* client.getRun(delivery.runId);
        return { delivery, run };
      });
    }),
  );
}
