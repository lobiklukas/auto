/**
 * Inline feedback next to the action it is about. Errors are `role="alert"`
 * (announced at once); a notice is `role="status"` (announced politely). Use
 * a toast (`toast` from `@/components/ui/sonner`) for transient success.
 */
import type { Html } from "effect/ui/html";
import { Alert as AlertBox } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

/** What went wrong: one line, the problem and, when there is one, the recovery. */
export const ErrorAlert = <M>(h: Html.H<M>, className?: string) =>
  AlertBox(h, {
    variant: "destructive",
    class: cn("border-destructive/30 bg-destructive/[0.06] text-[13px]", className),
  })
    .attr("role", "alert")
    .attr("data-slot", "alert");

/** What just happened, when it belongs on the page rather than in a toast. */
export const Notice = <M>(h: Html.H<M>, className?: string) =>
  AlertBox(h, { class: cn("border-border-strong bg-raised text-[13px]", className) })
    .attr("role", "status")
    .attr("data-slot", "notice");
