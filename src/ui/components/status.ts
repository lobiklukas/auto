/**
 * Run and delivery status as an icon, a word and a hue, never the hue alone.
 * `data-status` carries the raw value for tests and styles.
 */
import type { Html } from "effect/ui/html";
import { Icon, type IconData } from "@/lib/icon";
import {
  AlertCircleIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleSlashIcon,
  CircleXIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { DeliveryStatus } from "../../domain/Delivery.ts";
import type { RunStatus } from "../../domain/Run.ts";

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

/** A 10% tint and a matching border per tone (callouts, chips). */
export const toneTint: Record<Tone, string> = {
  success: "border-success/25 bg-success/10 text-success",
  warning: "border-warning/25 bg-warning/10 text-warning",
  info: "border-info/25 bg-info/10 text-info",
  destructive: "border-destructive/25 bg-destructive/10 text-destructive",
  neutral: "border-border-strong bg-white/[0.04] text-muted-foreground",
};

export type StatusLook = {
  readonly label: string;
  readonly tone: Tone;
  /** null: a pulsing dot (work in progress). */
  readonly icon: IconData | null;
};

export const runStatusLook: Record<RunStatus, StatusLook> = {
  queued: { label: "Queued", tone: "info", icon: CircleDashedIcon },
  running: { label: "Running", tone: "warning", icon: null },
  succeeded: { label: "Succeeded", tone: "success", icon: CircleCheckIcon },
  failed: { label: "Failed", tone: "destructive", icon: CircleXIcon },
  cancelled: { label: "Cancelled", tone: "neutral", icon: CircleSlashIcon },
  interrupted: { label: "Interrupted", tone: "destructive", icon: AlertCircleIcon },
};

export const deliveryStatusLook: Record<DeliveryStatus, StatusLook> = {
  pending: { label: "pending", tone: "info", icon: CircleDashedIcon },
  accepted: { label: "accepted", tone: "success", icon: CircleCheckIcon },
  ignored: { label: "ignored", tone: "neutral", icon: CircleSlashIcon },
  rejected: { label: "rejected", tone: "destructive", icon: CircleXIcon },
  failed: { label: "failed", tone: "destructive", icon: AlertCircleIcon },
};

/** The status glyph: an icon, or for work in progress a pulsing dot. */
export const StatusGlyph = <M>(h: Html.H<M>, look: StatusLook, className?: string) =>
  look.icon === null
    ? h.span
        .attr("aria-hidden", "true")
        .class(cn("relative inline-flex size-3.5 shrink-0 items-center justify-center", className))
        .children(h.span.class(cn("size-2 rounded-full animate-pulse-ring", toneFill[look.tone])))
    : Icon(h, look.icon, { class: cn("size-3.5 shrink-0", toneText[look.tone], className) });

/** A bare dot in the tone (sidebar rows, dense lists); pulses for work in progress. */
export const StatusDot = <M>(h: Html.H<M>, look: StatusLook | null) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "inline-block size-2 shrink-0 rounded-full",
        look === null ? "border border-faint" : toneFill[look.tone],
        look?.icon === null && "animate-pulse-ring",
      ),
    );

const label = <M>(h: Html.H<M>, look: StatusLook, status: string) =>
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
  label(h, runStatusLook[status], status);

export const DeliveryStatusLabel = <M>(h: Html.H<M>, status: DeliveryStatus) =>
  label(h, deliveryStatusLook[status], status);
