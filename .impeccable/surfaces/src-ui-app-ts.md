---
version: 1
slug: "src-ui-app-ts"
primary_target: "src/ui/App.ts"
related_targets: ["src/ui/pages"]
---

# Surface: auto dashboard (all routes under src/ui)

Mode: Operate. Audience: the workflow author, who checks "did it run, did it pass, why not" and retries; an operator keeping dozens of automations. Task frequency: many short visits after a push or a curl.

## Direction contract

THESIS: A run console in the Vercel tradition. Status comes first and the real thing appears verbatim: ids, hook URLs, payloads and raw logs. It replaces the current stack of fat rounded cards, each with its own button row (an admin template), with dense hairline-ruled lists whose rows read left to right as status → name → evidence → action.

OWN-WORLD: Dark only. The ground is true black (#000), panels #0a0a0a, raised #111. Borders are white-alpha hairlines (8% and 14%). Text is #ededed with #a1a1a1 for muted and #707070 for faint. The primary action is a white fill with black text. Colour only ever means state: green succeeded, amber running (a pulsing ring), blue queued, red failed or interrupted, and grey cancelled or disabled, always with an icon and a word as well. Geist Sans for the UI and Geist Mono for ids, paths, timestamps, durations and logs, with tabular numerals. Radii: 6px for controls, 8px for panels. Focus is a 2px white-alpha ring.

STORY: The visitor sees every automation's health in one scan (the run strip). They open the failing one and read the stderr line in the terminal pane, then Retry or Run now without leaving the page.

FIRST VIEWPORT: A 56px top bar holds the auto mark, the underline tabs (Automations / Deliveries / Secrets) and Log out. Below it sits the page header: an h1 "Automations", the count, Refresh, and the white "New automation" button. A full-width ruled list follows. Each row shows the last-run status icon, the name, repo and policy in mono, the trigger chip, a strip of the 16 most recent runs (each bar links to its run) and the last-run time, with Run now and icon actions on the right. Below that is Runs: a ruled run list on the left and a sticky run-detail panel on the right, whose terminal log pane has CSS-counter line numbers.

FORM: Product shell (top bar + tabs), list → detail, settings-style sectioned forms. seed: none (pinned) — "similar note as vercel... clarity, simplicity, precision, consistency, and functionality. Its visual identity is strongly influenced by developer tools, terminal interfaces, and modern SaaS applications." Dark only (user answer).

SIGNATURE: the per-automation run strip (status bars, oldest → newest, height constant, links to runs) and the terminal log pane (gutter numbers, stderr tinted red, live caret while running).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
