# Deliveries

Every request to a hook, and every manual run, is recorded as a delivery: accepted (it queued a run),
ignored (the automation is disabled or a filter missed), rejected (the token or signature was wrong) or
failed. The Deliveries tab lists them status-first, with a detail panel holding the request body,
headers, event, the run it queued, and Replay.

## Sub-features

- `dlv-list`: "Delivery history" rows show the status, the automation, the source and the reason.
- `dlv-filter`: "Filter by automation" and the row link "Deliveries of X" scope the list.
- `dlv-detail`: "Body", "Headers" and "Event" blocks, and a run link named `run_… (status)`.
- `dlv-replay`: "Replay" on an accepted delivery records a new delivery and run ("Replayed as dlv_…").

## How to get to it (user POV)

- The "Deliveries" tab in the top bar, or `/deliveries`.
- The row menu "More actions for X" → "Deliveries of X", or the automation page's menu.

## Driving it with agent-browser

Preconditions: the baseline seed (it holds one rejected delivery for `deploy-preview` and one ignored delivery for `release-notes`).

- **List.** Open `/deliveries`. "Delivery history" has ≥ 10 items, and `[data-status="rejected"]` and `[data-status="ignored"]` are both present.
- **Filter.** On `/automations` choose "More actions for deploy-preview" → "Deliveries of deploy-preview". The URL is `/deliveries?automation=aut_…` and the list holds 2 items (rejected + accepted).
- **Detail.** Choose the rejected row. Region "Delivery detail" shows the reason `token required …` and no Replay (it is disabled for rejected). Choose the accepted row: "Body" contains `"sha": "e678c66"` and the run link reads `run_… (succeeded)` and goes to `/runs/run_…`.
- **Replay.** Choose "Replay". The toast "Replayed as dlv_…: …" appears and the list count goes up by 1. `curl -s "localhost:5173/api/deliveries?automationId=<id>"` shows the new delivery.
- **Proof.** `scripts/shot.sh deliveries-rejected`, `scripts/shot.sh deliveries-replayed`, and save the API JSON.

## Gotchas

- Rejected deliveries do not store their body ("body of N bytes not stored"). That is by design.
- Replay of `deploy-preview` runs the nightly-build fixture (~3 s). Wait for the run link status to settle.
