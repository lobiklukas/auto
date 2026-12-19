/**
 * Page-level building blocks shared by every page: the page header, the
 * section header, ruled lists, panels and the key/value grid. Pages compose
 * these instead of repeating class strings.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { cn } from "@/lib/utils";

/** A bordered surface on the black ground. */
export const panelClass = "rounded-lg border border-border bg-card";

/** A list whose rows are ruled by hairlines inside one border. */
export const ruledListClass =
  "divide-y divide-border overflow-hidden rounded-lg border border-border bg-card";

/** A row in a ruled list that is a link or button: hover tint, selected state from `aria-current`. */
export const ruledRowLinkClass =
  "group/row relative flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-150 hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-white/[0.07]";

/** Small mono metadata (ids, paths, timestamps). */
export const metaClass = "font-mono text-xs text-muted-foreground tabular-nums";

/** Section label inside a panel ("Logs", "Event"): quiet, sentence case. */
export const subheadingClass = "text-[13px] font-medium text-foreground";

/** A page's title row: the page's h1, an optional line under it, and its actions on the right. */
export const PageHeader = <M, A extends View.Children<M> = readonly []>(
  h: Html.H<M>,
  options: { readonly title: string; readonly description?: string; readonly actions?: A },
) =>
  h.div
    .class("flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-6")
    .children(
      h.div
        .class("flex min-w-0 flex-col gap-1.5")
        .children(
          h.h1
            .class("text-2xl font-semibold tracking-[-0.02em] text-balance")
            .children(options.title),
          options.description !== undefined &&
            h.p
              .class("max-w-2xl text-sm text-muted-foreground text-pretty")
              .children(options.description),
        ),
      options.actions !== undefined &&
        h.div.class("flex flex-wrap items-center gap-2").children(options.actions),
    );

/** A section's heading row: the title, an optional count, and controls on the right. */
export const SectionHeader = <M, A extends View.Children<M> = readonly []>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly count?: number | undefined;
    readonly level?: "h2" | "h3";
    readonly actions?: A;
  },
) =>
  h.div
    .class("flex min-h-9 flex-wrap items-center justify-between gap-3")
    .children(
      h.div
        .class("flex items-baseline gap-2")
        .children(
          (options.level === "h3" ? h.h3 : h.h2)
            .class("text-base font-semibold tracking-[-0.01em]")
            .children(options.title),
          options.count !== undefined &&
            h.span
              .class("font-mono text-xs text-faint tabular-nums")
              .children(String(options.count)),
        ),
      options.actions !== undefined &&
        h.div.class("flex flex-wrap items-center gap-2").children(options.actions),
    );

/** A label/value pair for a `dl` grid; `mono` for machine values. */
export const Fact = <M, V extends View.Children<M>[number]>(
  h: Html.H<M>,
  label: string,
  value: V,
  options: { readonly mono?: boolean; readonly className?: string } = {},
) =>
  h.div
    .class(cn("flex min-w-0 flex-col gap-1", options.className))
    .children(
      h.dt.class("text-xs text-muted-foreground").children(label),
      h.dd
        .class(
          cn(
            "min-w-0 truncate text-[13px] text-foreground",
            options.mono !== false && "font-mono tabular-nums",
          ),
        )
        .children(value),
    );

/** The `dl` around Facts: a responsive grid ruled like a spec sheet. */
export const factGridClass = "grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3";

/** Inline code chip for a value shown verbatim (env keys, paths). */
export const codeChipClass =
  "inline-flex h-5 items-center rounded-sm border border-border bg-raised px-1.5 font-mono text-[11px] text-muted-foreground";

/** The muted line under a loading list. */
export const Loading = <M>(h: Html.H<M>, text: string) =>
  h.p
    .attr("aria-busy", "true")
    .class("flex items-center gap-2 py-6 text-[13px] text-muted-foreground")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("size-3.5 animate-spin rounded-full border-2 border-white/15 border-t-white/70"),
      text,
    );
