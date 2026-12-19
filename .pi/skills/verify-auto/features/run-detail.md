# Run now and run detail

A user queues a run, either with "Run now" (a JSON event) or by POSTing to the webhook, and follows it on
its own page, `/runs/<id>`. The page shows:

- the automation name and status, the run id (with a copy button), and Cancel or Retry;
- facts: delivery, attempt, exit code, worker, timestamps and duration;
- the error callout;
- a wide log terminal with numbered lines (stderr tinted), which streams while the run is going;
- the event payload.

## Sub-features

- `run-now`: "Run now: X" opens a sheet with form "Run X now". "Queue run" queues a manual run, toasts "Run queued" and opens `/runs/<id>`.
- `run-hook`: `POST /hooks/<id>` queues a run that appears in the "Runs" table within about 2 s.
- `run-live`: "Logs (live)" streams lines with a caret; it becomes "Logs" with a line count when the run is done.
- `run-cancel`: "Cancel" on a running run ends it `cancelled`.
- `run-retry`: "Retry" on a finished run queues a new run with the same event, toasts "Retry queued" and navigates to it.
- `run-error`: a failed run shows its error callout and its stderr lines.

## How to get to it (user POV)

- "Run now" on an automation's row in `/automations`, or on its page `/automations/<id>`.
- From a terminal: `curl -X POST localhost:5173/hooks/<id> -d '{…}'`, then open "Runs".
- A row in any runs table (the run id link covers the row), a run-strip bar, or "View run of X" on the overview.

## Driving it with agent-browser

Preconditions: the baseline seed, and the executor is polling (doctor.sh).

- **Run now.** Open `/automations` and run `agent-browser --session $S find role button click --name "Run now: hello-auto" --exact`. The form "Run hello-auto now" opens with "Event (JSON)" set to `{}`. Fill it with `agent-browser --session $S find label "Event (JSON)" fill '{"name":"verify"}'` and choose "Queue run". The toast "Run queued" appears, the URL becomes `/runs/run_…`, and within about 5 s `pre[aria-label=logs]` contains `hola, verify!`.
- **Hook.** Fire `curl -s -X POST localhost:5173/hooks/<long-sync id> -H 'content-type: application/json' -d '{"source":"verify"}'` and keep `run.id`. Open `/runs/<id>`. The heading reads "Logs (live)", lines `sync batch N/300` arrive, and `[data-status="running"]` is shown.
- **Cancel.** Choose "Cancel". The button reads "Cancelling…", then `[data-status="cancelled"]` appears. `curl -s localhost:5173/api/runs/<id>` returns `"status":"cancelled"`.
- **Error.** Open `/runs/<flaky-tests failed run id>`. The callout (`role=note`, titled "Run error") reads "workflow exited with code 1", and the first `span.log-line[data-stream="stderr"]` reads `✗ src/executor/worker.test.ts > lease expiry requeues the run`.
- **Retry.** On that run, choose "Retry". The toast "Retry queued" appears, the URL moves to the new run, and the run ends `[data-status="failed"]` again (the fixture always fails).
- **Proof.** Take `scripts/shot.sh run-live` mid-stream and `scripts/shot.sh run-failed`, then save `curl -s localhost:5173/api/runs/<id>/logs > .verify/evidence/run-logs.json`.

## Gotchas

- `hello-auto` uses dedupe `active`. Two quick manual runs with the same dedupe key reuse one run ("Run reused"), so leave the key empty.
- A cancel takes up to one heartbeat to land (lease/3, about 20 s by default). Wait for the status, not for the button.
- The line numbers are CSS counters, so they aren't part of the text. Assert on the log text, not on the numbers.
- The log pane stays anchored to the bottom. Scroll up before screenshotting early lines, or use "Wrap lines" for long lines.
- `getByLabel("logs")` also matches the "Copy logs" button, so use an exact match (`pre[aria-label=logs]`).
