# Automations overview

The home page lists every automation as a ruled row. Each row shows the last run's status, the name,
the trigger chip (HTTP, HTTP · token, Sentry), the repo and `.auto` folder, the run policy, the webhook
`POST /hooks/<id>` with a copy button, the env keys, a strip of the 16 most recent runs (each bar links
to its run), and the row actions. Clicking a name filters the Runs section below it to that automation.

## Sub-features

- `ov-list`: one row per automation with status glyph, trigger chip, policy and env chips.
- `ov-strip`: run-strip bars coloured by status, oldest → newest, each a link to `?run=<id>`.
- `ov-filter`: the name link and the "Filter by automation" select both set `?automation=`, and a second click on the name clears it.
- `ov-copy`: "Copy webhook URL of X" writes the full URL to the clipboard and announces it.
- `ov-delete`: "Delete X" asks first ("Confirm delete X" / "Keep X"), and confirming removes the row and its queued runs.

## How to get to it (user POV)

- Open http://127.0.0.1:5173/, or choose the "Automations" tab in the top bar.
- Choose an automation's name to focus its runs.

## Driving it with agent-browser

Preconditions: the baseline seed; `flaky-tests` has one failed run and `hello-auto` has two succeeded runs.

- **List.** Run `agent-browser --session $S open http://127.0.0.1:5173/` and `agent-browser --session $S wait --text "triage-errors"`. The region "Automations" has 7 `li[data-automation-id]`, `[data-trigger="sentry"]` reads "Sentry", and `release-notes` shows the "Disabled" badge and "no runs yet".
- **Strip.** Run `agent-browser --session $S get count '[data-automation-id] [data-strip-status]'`. It is ≥ 7. `flaky-tests`' row holds a `[data-strip-status="failed"]` bar. Click it with `agent-browser --session $S click '[data-strip-status="failed"]'`: the URL gains `?run=run_…` and the region "Run detail" shows "Failed".
- **Filter.** Click the name with `agent-browser --session $S find role link click --name "hello-auto" --exact`. The URL is `/?automation=aut_…`, the list "Run history" holds only hello-auto runs (2), and the select "Filter by automation" shows hello-auto. Clicking the name again returns to `/`.
- **Copy.** Run `agent-browser --session $S find role button click --name "Copy webhook URL of hello-auto" --exact`. A `role=status` reads "Copied the webhook URL http://127.0.0.1:5173/hooks/aut_….", or "Webhook URL: …" where clipboard access is denied.
- **Delete.** Create a throwaway first: `curl -s -X POST localhost:5173/api/automations -H 'content-type: application/json' -d '{"name":"verify-delete","repo":"examples/hello-auto"}'`, then reload. Choose "Delete verify-delete", then "Confirm delete verify-delete". The status reads "Deleted verify-delete." and `curl -s localhost:5173/api/automations` no longer lists it.
- **Proof.** `scripts/shot.sh overview-list`, `scripts/shot.sh overview-filtered`, and save `curl -s localhost:5173/api/runs > .verify/evidence/overview-runs.json`.

## Gotchas

- The strips read the newest 50 runs across all automations (the API's default page). A busy automation can push a quiet one's bars out.
- `long-sync`'s seeded live run finishes after 5 minutes. After that its strip shows succeeded, not running.
- Delete also cancels the automation's queued runs. Never delete a seeded automation; other journeys need them.
- Clipboard writes need a focused page. Headless runs may get the "Webhook URL: …" fallback, which still proves the button.
