import type { Html } from "effect/ui/html";
import { Icon } from "@/lib/icon";
import { Loader2Icon } from "@/lib/icons";
import { cn } from "@/lib/utils";

/** A spinning loading indicator, announced as "Loading": `Spinner(h, { class: "size-6" })`. */
export const Spinner = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  Icon(h, Loader2Icon, { class: cn("size-4 animate-spin", options.class) }).attrs({
    "data-slot": "spinner",
    role: "status",
    "aria-label": "Loading",
    "aria-hidden": undefined,
  });
