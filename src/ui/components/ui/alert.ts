import type { Html } from "effect/ui/html";

import { mergeClass } from "@/lib/utils";

export const alertClass =
  "flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/[0.08] px-3 py-2 text-[13px] text-destructive";

export const noticeClass =
  "flex items-start gap-2 rounded-md border border-border-strong bg-raised px-3 py-2 text-[13px] text-foreground";

/** What went wrong, announced at once (`role="alert"`). */
export const Alert = <M>(h: Html.H<M>) =>
  h.p.attrs({ role: "alert", "data-slot": "alert" }).forward(mergeClass(alertClass));

/** What just happened, announced politely (`role="status"`). */
export const Notice = <M>(h: Html.H<M>) =>
  h.p.attrs({ role: "status", "data-slot": "notice" }).forward(mergeClass(noticeClass));
