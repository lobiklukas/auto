import type { Html } from "effect/ui/html";

import { mergeClass } from "@/lib/utils";

export const alertClass = "text-sm text-destructive";

export const noticeClass = "rounded-lg border border-border bg-card px-3 py-2 text-sm";

/** What went wrong, announced at once (`role="alert"`). */
export const Alert = <M>(h: Html.H<M>) =>
  h.p.attrs({ role: "alert", "data-slot": "alert" }).forward(mergeClass(alertClass));

/** What just happened, announced politely (`role="status"`). */
export const Notice = <M>(h: Html.H<M>) =>
  h.p.attrs({ role: "status", "data-slot": "notice" }).forward(mergeClass(noticeClass));
