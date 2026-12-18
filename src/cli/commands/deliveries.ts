/** `auto deliveries list|get|replay`: what came in to a hook, and what became of it. */
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import { type Delivery, DeliveryListLimit, DeliveryStatus } from "../../domain/Delivery.ts";
import { DeliveryId } from "../../domain/Ids.ts";
import { withAutoClient } from "../connection.ts";
import { listFilterFlags, listQuery } from "../listFilters.ts";
import { emit, fields, orDash, table } from "../output.ts";

const idArgument = Argument.String("delivery").pipe(
  Argument.withDescription("The delivery's id (dlv_…)"),
  Argument.withSchema(DeliveryId),
);

const deliveryText = (delivery: Delivery): string =>
  fields([
    ["id", delivery.id],
    ["automation", delivery.automationId],
    ["source", delivery.source],
    ["status", delivery.status],
    ["reason", orDash(delivery.reason)],
    ["run", orDash(delivery.runId)],
    ["receivedAt", delivery.receivedAt],
    ["evaluatedAt", orDash(delivery.evaluatedAt)],
    ["headers", JSON.stringify(delivery.headers)],
    ["body", JSON.stringify(delivery.body) ?? "-"],
  ]);

const list = Command.make(
  "list",
  listFilterFlags(DeliveryStatus.literals, DeliveryListLimit),
  Effect.fn("cli.deliveries.list")(function* (filters) {
    const client = yield* AutoClient;
    const deliveries = yield* client.listDeliveries(yield* listQuery(filters));
    yield* emit(deliveries, (all) =>
      table(
        ["ID", "STATUS", "SOURCE", "RUN", "RECEIVED", "REASON"],
        all.map((delivery) => [
          delivery.id,
          delivery.status,
          delivery.source,
          orDash(delivery.runId),
          delivery.receivedAt,
          orDash(delivery.reason),
        ]),
      ),
    );
  }),
).pipe(Command.withDescription("List hook deliveries, newest first"), withAutoClient);

const get = Command.make(
  "get",
  { id: idArgument },
  Effect.fn("cli.deliveries.get")(function* ({ id }) {
    const client = yield* AutoClient;
    yield* emit(yield* client.getDelivery(id), deliveryText);
  }),
).pipe(Command.withDescription("Show one delivery with its headers and body"), withAutoClient);

const replay = Command.make(
  "replay",
  { id: idArgument },
  Effect.fn("cli.deliveries.replay")(function* ({ id }) {
    const client = yield* AutoClient;
    yield* emit(yield* client.replayDelivery(id), deliveryText);
  }),
).pipe(
  Command.withDescription(
    "Evaluate a delivery's stored body again as a new delivery (skips the signature check)",
  ),
  withAutoClient,
);

export const deliveries = Command.make("deliveries").pipe(
  Command.withDescription("Inspect and replay hook deliveries"),
  Command.withSubcommands([list, get, replay]),
);
