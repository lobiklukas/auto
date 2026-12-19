import type { Html } from "effect/ui/html";
import { Button as KitButton, type ButtonProps } from "effect/ui/kit";

import { cn, mergeClass } from "@/lib/utils";

export type ButtonVariant = "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";

export const buttonVariants: Record<ButtonVariant, string> = {
  default:
    "bg-primary text-primary-foreground hover:bg-white focus-visible:ring-ring disabled:bg-primary/60",
  destructive:
    "border-destructive/35 bg-destructive/10 text-destructive hover:border-destructive/60 hover:bg-destructive/15",
  outline:
    "border-border-strong bg-background text-foreground hover:border-white/25 hover:bg-hover aria-expanded:bg-hover",
  secondary:
    "border-border-strong bg-raised text-foreground hover:border-white/25 hover:bg-[#1a1a1a] aria-expanded:bg-[#1a1a1a]",
  ghost:
    "text-muted-foreground hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground",
  link: "h-auto! px-0! text-foreground underline-offset-4 hover:underline",
};

export type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

export const buttonSizes: Record<ButtonSize, string> = {
  default: "h-9 gap-2 px-3.5 text-sm",
  xs: "h-6 gap-1 rounded-sm px-2 text-xs",
  sm: "h-8 gap-1.5 px-3 text-[13px]",
  lg: "h-10 gap-2 px-4 text-sm",
  icon: "size-9",
  "icon-xs": "size-6 rounded-sm",
  "icon-sm": "size-8",
  "icon-lg": "size-10",
};

const buttonBase =
  "group/button inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-md border border-transparent font-medium transition-[background-color,border-color,color,box-shadow] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:not-aria-[haspopup]:translate-y-px aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50";

export type ButtonStyle = Readonly<{ variant?: ButtonVariant; size?: ButtonSize }>;

export const buttonClass = (style: ButtonStyle = {}) =>
  cn(buttonBase, buttonVariants[style.variant ?? "default"], buttonSizes[style.size ?? "default"]);

export type ButtonOptions<M> = ButtonStyle &
  Readonly<{
    props?: ButtonProps;
    onPress?: M;
  }>;

export const Button = <M>(h: Html.H<M>, options: ButtonOptions<M> = {}) =>
  KitButton(h, {
    ...(options.props === undefined ? {} : { props: options.props }),
    ...(options.onPress === undefined ? {} : { onPress: options.onPress }),
  })
    .attr("data-slot", "button")
    .forward(mergeClass(buttonClass(options)));
