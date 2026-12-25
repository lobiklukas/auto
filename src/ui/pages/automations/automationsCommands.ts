/**
 * The writes both automation pages make: copy an automation's webhook URL
 * and delete an automation. Each answers with an `AutomationActionResult`
 * message, whose cases both pages' messages include.
 */
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { toast } from "@/components/ui/sonner";
import { AutoClient } from "../../../client/AutoClient.ts";
import type { HookResponse } from "../../../domain/Delivery.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { apiPaths } from "../../../routes.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { RunsTag } from "../../runs/ListRuns.ts";

/** The cases of `AutomationActionResult`, spread into each page's message enum. */
export const automationActionResultCases = {
  CopiedHookUrl: { url: Schema.String, copied: Schema.Boolean },
  SucceededDeleteAutomation: { id: AutomationId, name: Schema.String },
  FailedDeleteAutomation: { id: AutomationId, reason: Schema.String },
};

export const AutomationActionResult = UiSchema.TaggedEnum(automationActionResultCases);
export type AutomationActionResult = typeof AutomationActionResult.Type;

/** Its queued runs are cancelled, so the runs are read again too. */
export class DeleteAutomation extends Command.Service<DeleteAutomation>()("auto/DeleteAutomation", {
  args: { id: AutomationId, name: Schema.String },
  success: AutomationActionResult,
  invalidates: () => [AutomationsTag, RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, name }) =>
        client.deleteAutomation(id).pipe(
          Effect.match({
            onSuccess: () => AutomationActionResult.SucceededDeleteAutomation({ id, name }),
            onFailure: (error) =>
              AutomationActionResult.FailedDeleteAutomation({ id, reason: error.message }),
          }),
        );
    }),
  );
}

/** The absolute URL of an automation's webhook, as this page was loaded from. */
export const hookUrlOf = (automationId: AutomationId): string => {
  const path = apiPaths.hook(automationId);
  return typeof document === "undefined" ? path : new URL(path, document.baseURI).href;
};

/** The curl that fires an HTTP trigger; a token goes in the query, as a placeholder. */
export const curlExample = (url: string, tokenSecret: string | undefined): string =>
  tokenSecret === undefined
    ? `curl -X POST ${url} -H 'content-type: application/json' -d '{}'`
    : `curl -X POST '${url}?token=…' -H 'content-type: application/json' -d '{}'`;

/** The toast for a copied webhook URL; when the clipboard refused, it shows the URL to copy by hand. */
export const copiedHookUrlToast = (url: string, copied: boolean) =>
  copied
    ? toast.success({ id: `copied-${url}`, title: `Copied the webhook URL ${url}` })
    : toast.info({ id: `copied-${url}`, title: `Webhook URL: ${url}` });

export const deletedToast = (id: AutomationId, name: string) =>
  toast.success({ id: `deleted-${id}`, title: `Deleted ${name}` });

/** The toast for a queued "Run now": queued, reused (a duplicate), or no run at all. */
export const queuedRunToast = ({ delivery, run }: HookResponse) =>
  run === null
    ? toast.warning({
        id: `delivery-${delivery.id}`,
        title: `Delivery ${delivery.status}`,
        ...(delivery.reason === null ? {} : { description: delivery.reason }),
      })
    : delivery.reason === null
      ? toast.success({ id: `queued-${run.id}`, title: "Run queued" })
      : toast.info({ id: `queued-${run.id}`, title: "Run reused", description: delivery.reason });

/**
 * Copies an automation's absolute webhook URL (what Sentry asks for), and
 * gives it back to show; the copy starts inside the click, as the clipboard
 * requires.
 */
export const CopyHookUrl = Command.make(
  "auto/CopyHookUrl",
  { args: { automationId: AutomationId } },
  ({ automationId }) =>
    Effect.suspend(() => {
      const url = hookUrlOf(automationId);
      return Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(
        Effect.match({
          onSuccess: () => AutomationActionResult.CopiedHookUrl({ url, copied: true }),
          onFailure: () => AutomationActionResult.CopiedHookUrl({ url, copied: false }),
        }),
      );
    }),
);
