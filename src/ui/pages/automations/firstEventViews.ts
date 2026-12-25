/**
 * The first event of an automation something else calls: what to do in the
 * sender while none has come, why one was refused, and that one arrived.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { buttonVariants } from "@/components/ui/button";
import { Icon, type IconData } from "@/lib/icon";
import { ArrowRightIcon, CircleCheckIcon, CircleXIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Automation } from "../../../domain/Automation.ts";
import type { Delivery } from "../../../domain/Delivery.ts";
import type { FirstEvent, HookSource } from "../../deliveries/FirstEvent.ts";
import { AppRoute } from "../../routes.ts";

/** The panel's sign: a pulsing dot while something may still come, else an outcome's icon. */
type Sign = "pending" | { readonly icon: IconData; readonly class: string };

const SignView = <M>(h: Html.H<M>, sign: Sign) =>
  sign === "pending"
    ? h.span
        .attr("aria-hidden", "true")
        .class("mx-1 my-1.5 size-2 shrink-0 rounded-full bg-info animate-pulse-ring")
    : Icon(h, sign.icon, { class: cn("mt-0.5 size-4 shrink-0", sign.class) });

const Panel = <M, A extends View.Children<M>>(
  h: Html.H<M>,
  options: {
    readonly state: FirstEvent["_tag"];
    readonly sign: Sign;
    readonly title: string;
    readonly link?: { readonly href: string; readonly label: string };
  },
  ...body: A
) =>
  h.div
    .attrs({ role: "status", "data-first-event": options.state })
    .class(
      "flex flex-wrap items-start gap-x-3 gap-y-3 rounded-md border border-border-strong bg-raised px-4 py-3",
    )
    .children(
      SignView(h, options.sign),
      h.div
        .class("flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm")
        .children(h.p.class("font-medium text-foreground").children(options.title), ...body),
      options.link !== undefined &&
        h.a
          .class(buttonVariants({ variant: "outline", size: "sm" }))
          .attr("href", options.link.href)
          .children(options.link.label, Icon(h, ArrowRightIcon, { class: "size-3.5" })),
    );

const textClass = "text-pretty text-muted-foreground";

/** What to do in the sender; the webhook URL is right under it. */
const Instructions = <M>(h: Html.H<M>, source: HookSource) =>
  source === "http"
    ? h.p
        .class(textClass)
        .children("Send a request to the URL below, for example with the curl command.")
    : h.ol
        .class("flex list-decimal flex-col gap-1 pl-4 text-muted-foreground")
        .children(
          h.li.children(
            "In Sentry, open your Internal Integration under Settings, Developer Settings, Custom Integrations.",
          ),
          h.li.children(
            "Set its Webhook URL to the one below and, under Webhooks, check ",
            h.strong.class("font-medium text-foreground").children("issue"),
            ".",
          ),
          h.li.children("Save it. The next issue webhook shows up here."),
        );

const deliveryLink = (delivery: Delivery) => ({
  href: AppRoute.Deliveries.href({
    search: { automation: delivery.automationId, delivery: delivery.id },
  }),
  label: "View delivery",
});

/** What usually puts a refused event right. */
const remedyOf = (source: HookSource, { status }: Delivery): string =>
  status !== "rejected"
    ? "Fix the cause, then replay the delivery or send another."
    : source === "sentry"
      ? "Check that the client secret is the integration's own, then trigger another webhook."
      : "Check the token and that the body is JSON, then send another.";

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The panel for `event`; null when it can't tell. */
export const FirstEventPanel = <M>(
  h: Html.H<M>,
  automation: Automation,
  source: HookSource,
  event: FirstEvent,
) => {
  switch (event._tag) {
    case "Unknown":
      return null;
    case "Waiting":
      return Panel(
        h,
        { state: event._tag, sign: "pending", title: "Waiting for the first event" },
        Instructions(h, source),
        !automation.enabled &&
          h.p
            .class(textClass)
            .children("The automation is disabled: an event shows up here, but starts no run."),
      );
    case "Checking":
      return Panel(
        h,
        {
          state: event._tag,
          sign: "pending",
          title: "Checking the first event",
          link: deliveryLink(event.delivery),
        },
        h.p.class(textClass).children("It arrived, and is being compared with the filters."),
      );
    case "Refused":
      return Panel(
        h,
        {
          state: event._tag,
          sign: { icon: CircleXIcon, class: "text-destructive" },
          title:
            event.delivery.status === "rejected"
              ? "The last request was refused"
              : "The last event could not be evaluated",
          link: deliveryLink(event.delivery),
        },
        event.delivery.reason !== null &&
          h.p
            .class("[overflow-wrap:anywhere] text-foreground")
            .children(sentence(event.delivery.reason)),
        h.p.class(textClass).children(remedyOf(source, event.delivery)),
      );
    case "Arrived": {
      const { delivery } = event;
      return Panel(
        h,
        {
          state: event._tag,
          sign: { icon: CircleCheckIcon, class: "text-success" },
          title: "First event received",
          link:
            delivery.runId === null
              ? deliveryLink(delivery)
              : {
                  href: AppRoute.Run.href({ params: { id: delivery.runId } }),
                  label: "View run",
                },
        },
        h.p
          .class(textClass, "[overflow-wrap:anywhere]")
          .children(
            delivery.runId === null
              ? `The connection works. This event started no run: ${sentence(delivery.reason ?? "it was ignored")}`
              : "The connection works, and the event started a run.",
          ),
      );
    }
  }
};
