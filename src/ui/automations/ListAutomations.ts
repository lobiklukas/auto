/**
 * Every automation. Pages that create, change or delete one invalidate
 * `AutomationsTag`; `RefreshAutomations` asks the server again.
 */
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Automation } from "../../domain/Automation.ts";

export const AutomationsTag = Query.Tag("automations");

export class ListAutomations extends Query.Service<ListAutomations>()("auto/ListAutomations", {
  success: Schema.Array(Automation),
  error: AutoClientError,
  // The CLI and other tabs change automations too: a page that mounts asks again.
  staleTime: 0,
  tags: [AutomationsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.listAutomations();
    }),
  );
}

export class RefreshAutomations extends Command.Service<RefreshAutomations>()(
  "auto/RefreshAutomations",
  { invalidates: () => [AutomationsTag] },
) {
  static readonly layer = this.toLayer(() => Effect.void);
}
