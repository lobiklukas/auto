/**
 * Run and delivery status as an icon, a word and a hue, never the hue alone.
 * `data-status` carries the raw value for tests and styles.
 */
import type { Html } from "effect/ui/html";
import { cn } from "@/lib/utils";
import type { DeliveryStatus } from "../../../domain/Delivery.ts";
import type { RunStatus } from "../../../domain/Run.ts";
import { Icon, type IconName } from "./icon.ts";

export type Tone = "success" | "warning" | "info" | "destructive" | "neutral";

/** Text colour per tone. */
export const toneText: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  info: "text-info",
  destructive: "text-destructive",
  neutral: "text-faint",
};

/** Solid fill per tone (dots and run-strip bars). */
export const toneFill: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  info: "bg-info",
  destructive: "bg-destructive",
  neutral: "bg-neutral/70",
};

type StatusLook = { readonly label: string; readonly tone: Tone; readonly icon: IconName | null };

export const runStatusLook: Record<RunStatus, StatusLook> = {
  queued: { label: "Queued", tone: "info", icon: "circleDashed" },
  running: { label: "Running", tone: "warning", icon: null },
  succeeded: { label: "Succeeded", tone: "success", icon: "circleCheck" },
  failed: { label: "Failed", tone: "destructive", icon: "circleX" },
  cancelled: { label: "Cancelled", tone: "neutral", icon: "circleSlash" },
  interrupted: { label: "Interrupted", tone: "destructive", icon: "circleAlert" },
};

export const deliveryStatusLook: Record<DeliveryStatus, StatusLook> = {
  pending: { label: "pending", tone: "info", icon: "circleDashed" },
  accepted: { label: "accepted", tone: "success", icon: "circleCheck" },
  ignored: { label: "ignored", tone: "neutral", icon: "circleSlash" },
  rejected: { label: "rejected", tone: "destructive", icon: "circleX" },
  failed: { label: "failed", tone: "destructive", icon: "circleAlert" },
};

/** The status glyph: an icon, or for "running" a pulsing dot. */
export const StatusGlyph = <M>(h: Html.H<M>, look: StatusLook) =>
  look.icon === null
    ? h.span
        .attr("aria-hidden", "true")
        .class("relative inline-flex size-3.5 shrink-0 items-center justify-center")
        .children(h.span.class(cn("size-2 rounded-full animate-pulse-ring", toneFill[look.tone])))
    : Icon(h, look.icon).class(cn("size-3.5 shrink-0", toneText[look.tone]));

const pill = <M>(h: Html.H<M>, look: StatusLook, status: string) =>
  h.span
    .attrs({ "data-slot": "status", "data-status": status, "data-tone": look.tone })
    .class(
      cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium",
        toneText[look.tone],
      ),
    )
    .children(StatusGlyph(h, look), look.label);

export const RunStatusLabel = <M>(h: Html.H<M>, status: RunStatus) =>
  pill(h, runStatusLook[status], status);

export const DeliveryStatusLabel = <M>(h: Html.H<M>, status: DeliveryStatus) =>
  pill(h, deliveryStatusLook[status], status);
