/** The filters `runs list` and `deliveries list` share, and the query they make. */
import { Effect, Option, type Schema } from "effect";
import { Flag } from "effect/cli";
import type { ListQuery } from "../client/AutoClient.ts";
import { findAutomation } from "./lookup.ts";

export const listFilterFlags = <const Status extends string>(
  statuses: ReadonlyArray<Status>,
  limit: Schema.ConstraintCodec<number, number, never, never>,
) => ({
  automation: Flag.String("automation").pipe(
    Flag.withDescription("Only this automation's (id or name)"),
    Flag.optional,
  ),
  status: Flag.Literals("status", statuses).pipe(
    Flag.withDescription("Only those with this status"),
    Flag.optional,
  ),
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("At most this many, newest first (1..500, default 50)"),
    Flag.withSchema(limit),
    Flag.optional,
  ),
});

type ListFilters<Status> = {
  readonly automation: Option.Option<string>;
  readonly status: Option.Option<Status>;
  readonly limit: Option.Option<number>;
};

/** The query for `filters`; an automation is looked up by id or name. */
export const listQuery = Effect.fn("cli.listQuery")(function* <Status extends string>(
  filters: ListFilters<Status>,
) {
  const automation = yield* Effect.transposeOption(Option.map(filters.automation, findAutomation));
  const query: ListQuery<Status> = {
    automationId: Option.getOrUndefined(Option.map(automation, (found) => found.id)),
    status: Option.getOrUndefined(filters.status),
    limit: Option.getOrUndefined(filters.limit),
  };
  return query;
});
