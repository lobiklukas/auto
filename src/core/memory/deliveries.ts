import { Effect, Layer, Ref } from "effect";
import type { Delivery } from "../../domain/Delivery.ts";
import { DeliveryStore } from "../stores.ts";

/** In-memory DeliveryStore for tests (Ref operations cannot fail). */
export const memoryDeliveryStore: Layer.Layer<DeliveryStore> = Layer.effect(
  DeliveryStore,
  Effect.gen(function* () {
    const rows = yield* Ref.make(new Map<string, Delivery>());
    const put = (delivery: Delivery) =>
      Ref.update(rows, (map) => new Map(map).set(delivery.id, delivery));
    return DeliveryStore.of({
      insert: put,
      update: put,
      get: (id) => Ref.get(rows).pipe(Effect.map((map) => map.get(id))),
      list: ({ automationId, status, limit }) =>
        Ref.get(rows).pipe(
          Effect.map((map) =>
            [...map.values()]
              .filter(
                (delivery) =>
                  (automationId === undefined || delivery.automationId === automationId) &&
                  (status === undefined || delivery.status === status),
              )
              .sort((a, b) =>
                a.receivedAt === b.receivedAt
                  ? b.id.localeCompare(a.id)
                  : b.receivedAt.localeCompare(a.receivedAt),
              )
              .slice(0, limit),
          ),
        ),
    });
  }),
);
