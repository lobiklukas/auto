import type { Component, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  ScrollArea as ScrollAreaPrimitive,
  type ScrollAreaOrientation,
  type ScrollAreaProps,
} from "effect/ui/kit";
import { cn } from "@/lib/utils";

type ScrollAreaParts = Component.Headless.Parts<typeof ScrollAreaPrimitive>;

interface ClassOption {
  readonly class?: string | undefined;
}

/** The outer box, from the kit's parts. Use it inside `ScrollAreaPrimitive`'s `view` for custom layouts. */
export const ScrollAreaRoot = <Msg>(
  h: Html.H<Msg>,
  scrollArea: ScrollAreaParts,
  options: ClassOption = {},
) => scrollArea.root(h.div.class(cn("relative", options.class))).attr("data-slot", "scroll-area");

/**
 * The element that scrolls, with natively hidden scrollbars, and the content
 * inside it. Children chained on the result go in the content.
 */
export const ScrollAreaViewport = <Msg>(
  h: Html.H<Msg>,
  scrollArea: ScrollAreaParts,
  options: ClassOption = {},
) =>
  scrollArea
    .content(h.div)
    .attr("data-slot", "scroll-area-content")
    .forward((content) =>
      scrollArea
        .viewport(
          h.div.class(
            cn(
              "size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1",
              options.class,
            ),
          ),
        )
        .attr("data-slot", "scroll-area-viewport")
        .children(content),
    );

/**
 * A custom scrollbar for one axis, shown while the pointer is over the area
 * or it scrolls. It returns `undefined` while that axis doesn't overflow,
 * unless `keepMounted` is `true`.
 */
export const ScrollBar = <Msg>(
  h: Html.H<Msg>,
  scrollArea: ScrollAreaParts,
  options: ClassOption & {
    /** `"vertical"` by default. */
    readonly orientation?: ScrollAreaOrientation | undefined;
    readonly keepMounted?: boolean | undefined;
  } = {},
) =>
  scrollArea
    .scrollbar({
      element: h.div.class(
        cn(
          "data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent data-vertical:h-full data-vertical:w-2.5 data-vertical:border-l data-vertical:border-l-transparent flex touch-none p-px transition-colors select-none",
          options.orientation === "horizontal" ? "flex-col" : "h-full",
          options.class,
        ),
      ),
      thumb: h.div
        .class("rounded-full relative flex-1 bg-border")
        .attr("data-slot", "scroll-area-thumb"),
      orientation: options.orientation,
      keepMounted: options.keepMounted,
    })
    ?.attrs({
      "data-slot": "scroll-area-scrollbar",
      "data-orientation": options.orientation ?? "vertical",
    });

/** The square where both scrollbars meet. It returns `undefined` unless both axes overflow. */
export const ScrollAreaCorner = <Msg>(
  h: Html.H<Msg>,
  scrollArea: ScrollAreaParts,
  options: ClassOption = {},
) => scrollArea.corner(h.div.class(cn(options.class)))?.attr("data-slot", "scroll-area-corner");

/**
 * A scroll container with custom scrollbars, styled as shadcn/ui's. Each
 * scrollbar shows only while its axis overflows. Two in one view each need a `key`.
 *
 * ```ts
 * ScrollArea(h, {
 *   class: "h-72 w-48 rounded-md border",
 *   children: [h.div.class("p-4").children(...tags.map((tag) => h.div.key(tag).children(tag)))]
 * })
 * ```
 */
export const ScrollArea = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key?: string | undefined;
    readonly props?: ScrollAreaProps | undefined;
    readonly class?: string | undefined;
    readonly viewportClass?: string | undefined;
    readonly children: View.Children<Msg, never>;
  },
) =>
  ScrollAreaPrimitive(h, {
    key: options.key,
    props: options.props,
    view: (scrollArea) =>
      ScrollAreaRoot(h, scrollArea, { class: options.class }).children(
        ScrollAreaViewport(h, scrollArea, { class: options.viewportClass }).children(
          ...options.children,
        ),
        ScrollBar(h, scrollArea),
        ScrollBar(h, scrollArea, { orientation: "horizontal" }),
        ScrollAreaCorner(h, scrollArea),
      ),
  });

export { ScrollAreaPrimitive };
