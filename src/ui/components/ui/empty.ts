import type { Html } from "effect/ui/html";

import { cn, mergeClass } from "@/lib/utils";

export const emptyClass =
  "flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-border-strong px-6 py-10 text-center text-balance";

export const emptyHeaderClass = "flex max-w-sm flex-col items-center gap-1.5";

export type EmptyMediaVariant = "default" | "icon";

export const emptyMediaClass =
  "mb-2 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0";

export const emptyMediaVariants: Record<EmptyMediaVariant, string> = {
  default: "bg-transparent",
  icon: "flex size-9 shrink-0 items-center justify-center rounded-md border border-border-strong bg-raised text-muted-foreground [&_svg]:size-4",
};

export const emptyTitleClass = "font-heading text-sm font-medium text-foreground";

export const emptyDescriptionClass =
  "text-[13px] leading-relaxed text-muted-foreground text-pretty";

const part = <M>(h: Html.H<M>, slot: string, base: string) =>
  h.div.attr("data-slot", slot).forward(mergeClass(base));

const EmptyRoot = <M>(h: Html.H<M>) => part(h, "empty", emptyClass);

const Header = <M>(h: Html.H<M>) => part(h, "empty-header", emptyHeaderClass);

const Media = <M>(h: Html.H<M>, options: Readonly<{ variant?: EmptyMediaVariant }> = {}) =>
  h.div
    .attrs({ "data-slot": "empty-icon", "data-variant": options.variant ?? "default" })
    .forward(mergeClass(cn(emptyMediaClass, emptyMediaVariants[options.variant ?? "default"])));

const Title = <M>(h: Html.H<M>) => part(h, "empty-title", emptyTitleClass);

const Description = <M>(h: Html.H<M>) => part(h, "empty-description", emptyDescriptionClass);

export const Empty = Object.assign(EmptyRoot, { Header, Media, Title, Description });
