import type { Html } from "effect/ui/html";
import { Icon, type IconData } from "@/lib/icon";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, MoreHorizontalIcon } from "@/lib/icons";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The trail's landmark: `Breadcrumb(h).children(BreadcrumbList(h).children(...))`. */
export const Breadcrumb = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.nav
    .class(cn("", options.class))
    .attrs({ "aria-label": "breadcrumb", "data-slot": "breadcrumb" });

/** The ordered list of crumbs and separators. */
export const BreadcrumbList = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.ol
    .class(
      cn(
        "text-muted-foreground gap-1.5 text-sm flex flex-wrap items-center wrap-break-word",
        options.class,
      ),
    )
    .attr("data-slot", "breadcrumb-list");

/** One crumb: `BreadcrumbItem(h).children(BreadcrumbLink(h).attr("href", "/").children("Home"))`. */
export const BreadcrumbItem = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.li
    .class(cn("gap-1 inline-flex items-center", options.class))
    .attr("data-slot", "breadcrumb-item");

/** A link to an ancestor page: `BreadcrumbLink(h).attr("href", "/docs").children("Docs")`. */
export const BreadcrumbLink = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.a
    .class(cn("hover:text-foreground transition-colors", options.class))
    .attr("data-slot", "breadcrumb-link");

/** The current page, last in the trail: `BreadcrumbPage(h).children("Breadcrumb")`. */
export const BreadcrumbPage = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(cn("text-foreground font-normal", options.class)).attrs({
    "data-slot": "breadcrumb-page",
    role: "link",
    "aria-disabled": "true",
    "aria-current": "page",
  });

/** The mark between two crumbs: a chevron, or the `icon` you pass, such as `SlashIcon`. */
export const BreadcrumbSeparator = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly icon?: IconData | IconData | undefined } = {},
) =>
  h.li
    .class(cn("[&>svg]:size-3.5", options.class))
    .attrs({ "data-slot": "breadcrumb-separator", role: "presentation", "aria-hidden": "true" })
    .children(Icon(h, options.icon ?? ChevronRightIcon, { class: "rtl:rotate-180" }));

/** Three dots standing for collapsed crumbs. */
export const BreadcrumbEllipsis = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .class(cn("size-5 [&>svg]:size-4 flex items-center justify-center", options.class))
    .attrs({ "data-slot": "breadcrumb-ellipsis", role: "presentation", "aria-hidden": "true" })
    .children(Icon(h, MoreHorizontalIcon), h.span.class("sr-only").children("More"));
