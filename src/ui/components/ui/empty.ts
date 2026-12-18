import type { Html } from "effect/ui/html";

import { cn, mergeClass } from "@/lib/utils";

export const emptyClass =
  "gap-4 rounded-xl border border-dashed border-border p-6 flex w-full min-w-0 flex-1 flex-col items-center justify-center text-center text-balance";

export const emptyHeaderClass = "gap-2 flex max-w-sm flex-col items-center";

export type EmptyMediaVariant = "default" | "icon";

export const emptyMediaClass =
  "mb-2 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0";

export const emptyMediaVariants: Record<EmptyMediaVariant, string> = {
  default: "bg-transparent",
  icon: "bg-muted text-foreground flex size-8 shrink-0 items-center justify-center rounded-lg",
};

export const emptyTitleClass = "text-sm font-medium tracking-tight font-heading";

export const emptyDescriptionClass = "text-sm/relaxed text-muted-foreground";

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
