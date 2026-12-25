/**
 * Whether an automation's trigger has ever let an event in: what its page shows
 * after it is created, until the sender is connected. It is read again every
 * few seconds until then. Manual runs and other trigger kinds do not count.
 */
import { Clock, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { DEFAULT_DELIVERY_LIST_LIMIT, Delivery } from "../../domain/Delivery.ts";
import { AutomationId } from "../../domain/Ids.ts";
import { awaitingEvaluation, DeliveriesTag } from "./ListDeliveries.ts";

export const FIRST_EVENT_POLL = "2 seconds";

/** The trigger kinds something else sends events to; a schedule fires by itself. */
export const HookSource = Schema.Literals(["http", "sentry"]);
export type HookSource = typeof HookSource.Type;

export const FirstEvent = Schema.TaggedUnion({
  /** Nothing has been sent yet. */
  Waiting: {},
  /** The newest one is being evaluated, and none before it got through. */
  Checking: { delivery: Delivery },
  /** None got through: the newest was rejected, or could not be evaluated. */
  Refused: { delivery: Delivery },
  /** One passed the trigger's verification, whether it started a run or a filter ignored it. */
  Arrived: { delivery: Delivery },
  /** There are more deliveries than were read, and none of those tells. */
  Unknown: {},
});
export type FirstEvent = typeof FirstEvent.Type;

const gotThrough = ({ status }: Delivery): boolean => status === "accepted" || status === "ignored";

/** What `deliveries` (an automation's newest `limit`, newest first), read at `readAt`, say of `source`. */
export const firstEventOf = (
  deliveries: ReadonlyArray<Delivery>,
  options: { readonly source: HookSource; readonly limit: number; readonly readAt: number },
): FirstEvent => {
  const sent = deliveries.filter((delivery) => delivery.source === options.source);
  const arrived = sent.findLast(gotThrough);
  if (arrived !== undefined) return { _tag: "Arrived", delivery: arrived };
  if (deliveries.length >= options.limit) return { _tag: "Unknown" };
  const newest = sent[0];
  if (newest === undefined) return { _tag: "Waiting" };
  return {
    _tag: awaitingEvaluation(newest, options.readAt) ? "Checking" : "Refused",
    delivery: newest,
  };
};

const settled = (event: FirstEvent): boolean =>
  event._tag === "Arrived" || event._tag === "Unknown";

export class GetFirstEvent extends Query.Service<GetFirstEvent>()("auto/GetFirstEvent", {
  args: { automationId: AutomationId, source: HookSource },
  success: FirstEvent,
  error: AutoClientError,
  staleTime: 0,
  // A failed read is tried again too: the page is waiting for something to happen.
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) && settled(result.value) ? undefined : FIRST_EVENT_POLL,
  tags: [DeliveriesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId, source }) =>
        Effect.gen(function* () {
          const limit = DEFAULT_DELIVERY_LIST_LIMIT;
          const deliveries = yield* client.listDeliveries({ automationId, limit });
          return firstEventOf(deliveries, {
            source,
            limit,
            readAt: yield* Clock.currentTimeMillis,
          });
        });
    }),
  );
}
