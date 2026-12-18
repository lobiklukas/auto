/**
 * One delivery and the run it queued, read again every second while it is
 * pending and every few seconds while its run is not finished.
 */
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Delivery } from "../../domain/Delivery.ts";
import { DeliveryId } from "../../domain/Ids.ts";
import { isFinished, Run } from "../../domain/Run.ts";
import { RunsTag, UNFINISHED_POLL } from "../runs/ListRuns.ts";
import { awaitingEvaluation, DeliveriesTag, PENDING_POLL } from "./ListDeliveries.ts";

export const DeliveryDetail = Schema.Struct({ delivery: Delivery, run: Schema.NullOr(Run) });
export type DeliveryDetail = typeof DeliveryDetail.Type;

export class GetDelivery extends Query.Service<GetDelivery>()("auto/GetDelivery", {
  args: { id: DeliveryId },
  success: DeliveryDetail,
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: (result) => {
    if (!AsyncResult.isSuccess(result)) return undefined;
    const { delivery, run } = result.value;
    if (awaitingEvaluation(delivery, result.timestamp)) return PENDING_POLL;
    return run !== null && !isFinished(run.status) ? UNFINISHED_POLL : undefined;
  },
  tags: [DeliveriesTag, RunsTag],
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
