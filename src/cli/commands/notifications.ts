/** `auto notifications list`: the attempts to notify an automation's webhook about a run. */
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { AutoClient } from "../../client/AutoClient.ts";
import { RunId } from "../../domain/Ids.ts";
import { NotificationListLimit } from "../../domain/Notification.ts";
import { withAutoClient } from "../connection.ts";
import { automationFlag, automationQuery } from "../listFilters.ts";
import { emit, orDash, table } from "../output.ts";

const list = Command.make(
  "list",
  {
    automation: automationFlag,
    run: Flag.String("run").pipe(
      Flag.withDescription("Only notifications about this run (run_…)"),
      Flag.withSchema(RunId),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("At most this many, newest first (1..500, default 50)"),
      Flag.withSchema(NotificationListLimit),
      Flag.optional,
    ),
  },
  Effect.fn("cli.notifications.list")(function* (filters) {
    const client = yield* AutoClient;
    const notifications = yield* client.listNotifications({
      automationId: yield* automationQuery(filters.automation),
      runId: Option.getOrUndefined(filters.run),
      limit: Option.getOrUndefined(filters.limit),
    });
    yield* emit(notifications, (all) =>
      table(
        ["ID", "STATUS", "AUTOMATION", "RUN", "SECRET", "ATTEMPTED", "REASON"],
        all.map((notification) => [
          notification.id,
          notification.status,
          notification.automationId,
          notification.runId,
          notification.secret,
          notification.attemptedAt,
          orDash(notification.reason),
        ]),
      ),
    );
  }),
).pipe(Command.withDescription("List notification attempts, newest first"), withAutoClient);

export const notifications = Command.make("notifications").pipe(
  Command.withDescription("Inspect run notifications"),
  Command.withSubcommands([list]),
);
