/** The filters `runs list`, `deliveries list` and `notifications list` share, and the queries they make. */
import { Effect, Option, type Schema } from "effect";
import { Flag } from "effect/cli";
import type { ListQuery } from "../client/AutoClient.ts";
import { findAutomation } from "./lookup.ts";

/** The `--automation <id|name>` filter the list commands share. */
export const automationFlag = Flag.String("automation").pipe(
  Flag.withDescription("Only this automation's (id or name)"),
  Flag.optional,
);

/** The id the `--automation` flag names, looked up by id or name; undefined when omitted. */
export const automationQuery = Effect.fn("cli.automationQuery")(function* (
  automation: Option.Option<string>,
) {
  const found = yield* Effect.transposeOption(Option.map(automation, findAutomation));
  return Option.getOrUndefined(Option.map(found, (each) => each.id));
});

export const listFilterFlags = <const Status extends string>(
  statuses: ReadonlyArray<Status>,
  limit: Schema.ConstraintCodec<number, number, never, never>,
) => ({
  automation: automationFlag,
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
  const automationId = yield* automationQuery(filters.automation);
  const query: ListQuery<Status> = {
    automationId,
    status: Option.getOrUndefined(filters.status),
    limit: Option.getOrUndefined(filters.limit),
  };
  return query;
});
