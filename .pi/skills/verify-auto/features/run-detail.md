# Run now and run detail

A user queues a run (the row's "Run now" with a JSON event, or by POSTing to the webhook) and follows it
in the run detail panel. The panel shows the status, attempt, exit code and timestamps, then a terminal
log pane with numbered lines (stderr tinted red) that streams while the run is going, then the event
payload. Unfinished runs offer Cancel; finished ones offer Retry.

## Sub-features

- `run-now`: "Run now: X" opens form "Run X now"; "Queue run" queues a manual run and selects it.
- `run-hook`: `POST /hooks/<id>` queues a run that appears in "Run history" within ~2 s.
- `run-live`: "Logs (live)" streams lines while the run is going; it turns into "Logs" with a line count when done.
- `run-cancel`: "Cancel" on a running run ends it `cancelled`.
- `run-retry`: "Retry" on a finished run queues a new run with the same event and selects it.
- `run-error`: a failed run shows its error callout and its stderr lines.

## How to get to it (user POV)

- The Automations page: an automation row's "Run now".
- A terminal: `curl -X POST localhost:5173/hooks/<id> -d '{…}'`, then the Runs list.
- Choosing a row in "Run history", a run-strip bar, or a `/?run=<id>` link.

## Driving it with agent-browser

Preconditions: the baseline seed; the executor is polling (doctor.sh).

- **Run now.** Run `agent-browser --session $S find role button click --name "Run now: hello-auto" --exact`. Form "Run hello-auto now" appears with "Event (JSON)" set to `{}`. Fill it with `agent-browser --session $S find label "Event (JSON)" fill '{"name":"verify"}'` and choose "Queue run". The status reads "Run queued.", the URL has `run=run_…`, and the "logs" pre contains `hola, verify!` within ~5 s.
- **Hook.** Fire `curl -s -X POST localhost:5173/hooks/<long-sync id> -H 'content-type: application/json' -d '{"source":"verify"}'` and keep `run.id`. Open `/?run=<id>`. The heading reads "Logs (live)", lines `sync batch N/300` arrive, and `[data-status="running"]` is shown.
- **Cancel.** Choose "Cancel". It reads "Cancelling…" and then `[data-status="cancelled"]`. `curl -s localhost:5173/api/runs/<id>` returns `"status":"cancelled"`.
- **Error.** Open `/?run=<flaky-tests failed run id>`. The callout reads "workflow exited with code 1", and `span.log-line[data-stream="stderr"]` contains `AssertionError`.
- **Retry.** On that run, choose "Retry". The status reads "Retry queued.", the URL moves to the new run, and it ends `[data-status="failed"]` again (the fixture always fails).
- **Proof.** Take `scripts/shot.sh run-live` mid-stream and `scripts/shot.sh run-failed`, and save `curl -s localhost:5173/api/runs/<id>/logs > .verify/evidence/run-logs.json`.

## Gotchas

- `hello-auto` uses dedupe `active`. Two quick manual runs with the same dedupe key reuse one run; leave the key empty.
- Cancel takes up to one heartbeat (lease/3, about 20 s by default) to land. Wait for the status, not the button.
- Line numbers are CSS counters: they are not in the text, so assert on log text, not on numbers.
- The log pane auto-anchors to the bottom (`flex-col-reverse`). Scroll up before you screenshot early lines.
