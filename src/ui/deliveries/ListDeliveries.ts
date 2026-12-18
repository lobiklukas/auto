/**
 * The newest deliveries, of one automation or all. While one is pending (a
 * Sentry webhook being evaluated) the list is read again every second.
 */
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Delivery } from "../../domain/Delivery.ts";
import { AutomationId } from "../../domain/Ids.ts";

export const DeliveriesTag = Query.Tag("deliveries");

export const PENDING_POLL = "1 second";

export class ListDeliveries extends Query.Service<ListDeliveries>()("auto/ListDeliveries", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: Schema.Array(Delivery),
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    result._tag === "Success" && result.value.some((delivery) => delivery.status === "pending")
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
