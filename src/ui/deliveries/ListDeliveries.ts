/**
 * The newest deliveries, of one automation or all. While one is pending (a
 * Sentry webhook being evaluated) the list is read again every second.
 */
import { Duration, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Delivery } from "../../domain/Delivery.ts";
import { AutomationId } from "../../domain/Ids.ts";

export const DeliveriesTag = Query.Tag("deliveries");

export const PENDING_POLL = "1 second";

/**
 * How long a pending delivery is polled for. One still pending after that
 * will stay so (its evaluation was cut off by a restart), so polling stops.
 */
const PENDING_WAIT = Duration.minutes(1);

/** Whether the delivery, read at `readAt` (epoch millis), may still be evaluated. */
export const awaitingEvaluation = (delivery: Delivery, readAt: number): boolean =>
  delivery.status === "pending" &&
  readAt - Date.parse(delivery.receivedAt) < Duration.toMillis(PENDING_WAIT);

export class ListDeliveries extends Query.Service<ListDeliveries>()("auto/ListDeliveries", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: Schema.Array(Delivery),
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) &&
    result.value.some((delivery) => awaitingEvaluation(delivery, result.timestamp))
      ? PENDING_POLL
      : undefined,
  tags: [DeliveriesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.listDeliveries(automationId === null ? {} : { automationId });
    }),
  );
}

export class RefreshDeliveries extends Command.Service<RefreshDeliveries>()(
  "auto/RefreshDeliveries",
  { invalidates: () => [DeliveriesTag] },
) {
  static readonly layer = this.toLayer(() => Effect.void);
}
