import type { Html } from "effect/ui/html";

import { cn, mergeClass } from "@/lib/utils";

export type BadgeVariant =
  | "default"
  | "secondary"
  | "destructive"
  | "success"
  | "warning"
  | "info"
  | "outline"
  | "ghost"
  | "link";

/** Tinted pills: the tint and the text share the state hue, so the text stays ≥4.5:1. */
export const badgeVariants: Record<BadgeVariant, string> = {
  default: "border-border-strong bg-white/[0.06] text-foreground",
  secondary: "border-border bg-raised text-muted-foreground",
  destructive: "border-destructive/25 bg-destructive/10 text-destructive",
  success: "border-success/25 bg-success/10 text-success",
  warning: "border-warning/25 bg-warning/10 text-warning",
  info: "border-info/25 bg-info/10 text-info",
  outline: "border-border-strong text-muted-foreground",
  ghost: "text-muted-foreground",
  link: "text-foreground underline-offset-4 hover:underline",
};

export const badgeClass =
  "inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full border border-transparent px-2 text-xs font-medium [&>svg]:pointer-events-none [&>svg]:size-3!";

export type BadgeOptions = Readonly<{ variant?: BadgeVariant }>;

export const Badge = <M>(h: Html.H<M>, options: BadgeOptions = {}) =>
  h.span
    .attrs({ "data-slot": "badge", "data-variant": options.variant ?? "default" })
    .forward(mergeClass(cn(badgeClass, badgeVariants[options.variant ?? "default"])));
