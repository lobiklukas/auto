/** One automation, to edit it. */
import { Effect } from "effect";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Automation } from "../../domain/Automation.ts";
import { AutomationId } from "../../domain/Ids.ts";
import { AutomationsTag } from "./ListAutomations.ts";

export class GetAutomation extends Query.Service<GetAutomation>()("auto/GetAutomation", {
  args: { id: AutomationId },
  success: Automation,
  error: AutoClientError,
  staleTime: 0,
  tags: [AutomationsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) => client.getAutomation(id);
    }),
  );
}
