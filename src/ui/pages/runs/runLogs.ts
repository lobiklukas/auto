/**
 * The run's terminal wells: its logs, one numbered row per line (stderr
 * tinted, a caret while live), and its result and event as JSON.
 */
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { formatJson } from "@/lib/format";
import { Icon } from "@/lib/icon";
import { CodeIcon, CopyIcon, TerminalIcon, WrapTextIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Run, RunLogChunk } from "../../../domain/Run.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { RunMessage } from "./RunModel.ts";

type H = Html.H<RunMessage>;

/** A black well with a header strip. */
export const wellClass = "overflow-hidden rounded-lg border border-border bg-background";
export const wellHeaderClass =
  "flex h-10 items-center gap-3 border-b border-border bg-card pr-1.5 pl-3";
export const wellTitleClass = "flex items-center gap-2 text-sm font-medium text-foreground";

type LogLine = {
  readonly key: string;
  readonly stream: RunLogChunk["stream"];
  readonly text: string;
};

/** One row per line: a chunk's text split at newlines, the trailing newline dropped. */
export const linesOf = (logs: ReadonlyArray<RunLogChunk>): ReadonlyArray<LogLine> =>
  logs.flatMap((chunk) => {
    const parts = chunk.text.split("\n");
    if (parts.length > 1 && parts.at(-1) === "") parts.pop();
    return parts.map((text, index) => ({
      key: `log-${chunk.seq}-${index}`,
      stream: chunk.stream,
      text,
    }));
  });

/** Enough for a thrown error's message and its ten stack frames. */
const ERROR_OUTPUT_LINES = 16;

/** The last lines the workflow wrote to stderr, blank ones left out: usually why it failed. */
export const lastErrorOutput = (logs: ReadonlyArray<RunLogChunk>): string =>
  linesOf(logs.filter((chunk) => chunk.stream === "stderr"))
    .map((line) => line.text)
    .filter((text) => text.trim() !== "")
    .slice(-ERROR_OUTPUT_LINES)
    .join("\n");

/** The logs as the workflow wrote them, for the clipboard. */
export const logText = (logs: ReadonlyArray<RunLogChunk>): string =>
  logs.map((chunk) => chunk.text).join("");

export const LogTerminal = (h: H, { logs, done }: FollowedRun, wrap: boolean) => {
  const lines = linesOf(logs);
  return h.section
    .attr("aria-label", "Logs")
    .class(wellClass)
    .children(
      h.div.class(wellHeaderClass).children(
        h.h2
          .class(wellTitleClass)
          .children(
            Icon(h, TerminalIcon, { class: "size-3.5 text-muted-foreground" }),
            done ? "Logs" : "Logs (live)",
          ),
        h.span
          .class("flex items-center gap-1.5 text-xs text-faint tabular-nums")
          .children(
            !done &&
              h.span
                .attr("aria-hidden", "true")
                .class("size-1.5 rounded-full bg-info animate-pulse-ring"),
            done ? `${lines.length} ${lines.length === 1 ? "line" : "lines"}` : "streaming",
          ),
        h.div.class("ml-auto flex items-center gap-0.5").children(
          Toggle(h, {
            size: "sm",
            class: "h-7 min-w-7 px-1.5 text-muted-foreground",
            props: { pressed: wrap },
            onToggle: ({ pressed }) => RunMessage.ToggledWrap({ pressed }),
          })
            .attrs({ "aria-label": "Wrap lines", title: "Wrap lines" })
            .children(Icon(h, WrapTextIcon)),
          Button(h, {
            variant: "ghost",
            size: "icon-sm",
            class: "text-muted-foreground",
            props: { type: "button", disabled: lines.length === 0 },
            onPress: RunMessage.ClickedCopy({ what: "logs" }),
          })
            .attrs({ "aria-label": "Copy logs", title: "Copy logs" })
            .children(Icon(h, CopyIcon)),
        ),
      ),
      // `flex-col-reverse` keeps the scroll anchored to the newest line while output streams in.
      h.div.class("flex max-h-[70vh] min-h-40 flex-col-reverse overflow-auto").children(
        h.pre
          .attr("aria-label", "logs")
          .attr("aria-live", done ? undefined : "polite")
          .class(
            cn(
              "log-lines flex-1 py-3 font-mono text-[13px] leading-5 text-foreground",
              !wrap && "w-max min-w-full [&_.log-line]:whitespace-pre",
            ),
          )
          .children(
            lines.length === 0
              ? h.span
                  .class("block px-4 text-muted-foreground")
                  .children(done ? "(no output)" : "Waiting for output…")
              : lines.map((line) =>
                  h.span
                    .key(line.key)
                    .attr("data-stream", line.stream)
                    .class("log-line")
                    .children(line.text === "" ? " " : line.text),
                ),
            !done &&
              lines.length > 0 &&
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "ml-[3.25rem] inline-block h-4 w-2 translate-y-0.5 bg-foreground/70 animate-caret",
                ),
          ),
      ),
    );
};

const JsonWell = (
  h: H,
  options: { readonly label: string; readonly caption: string; readonly text: string },
) =>
  h.section
    .attr("aria-label", options.label)
    .class(wellClass)
    .children(
      h.div
        .class(wellHeaderClass)
        .children(
          h.h2
            .class(wellTitleClass)
            .children(
              Icon(h, CodeIcon, { class: "size-3.5 text-muted-foreground" }),
              options.label,
            ),
          h.span.class("font-mono text-xs text-faint").children(options.caption),
        ),
      h.pre
        .attr("aria-label", options.label.toLowerCase())
        .class(
          "max-h-96 overflow-auto px-4 py-3 font-mono text-[13px] leading-5 text-muted-foreground",
        )
        .children(options.text),
    );

export const ResultWell = (h: H, run: Run) =>
  JsonWell(h, { label: "Result", caption: "result.json", text: formatJson(run.result) });

export const EventWell = (h: H, run: Run) =>
  JsonWell(h, { label: "Event", caption: "AUTO_EVENT", text: formatJson(run.event) });
