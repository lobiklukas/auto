# Secrets

Secrets are named, encrypted values handed only to the runs that bind them. The Secrets tab lists each
one with its description, the automations that use it, when it was last used and updated, and Rotate /
Edit description / Delete. The "Create secret" form sits beside the list. Values are never shown again.

## Sub-features

- `sec-create`: "Create secret" with Name, Value (password) and Description announces "Created secret X.".
- `sec-rotate`: "Rotate X" → "New value" → "Save value" announces "Rotated X.".
- `sec-describe`: "Edit description of X" → "New description" → "Save description".
- `sec-delete-guard`: deleting a secret in use is refused ("X is used by Y: remove it from them first.").
- `sec-delete`: "Delete X" → "Confirm delete X" announces "Deleted X." and removes the heading.

## How to get to it (user POV)

- The "Secrets" tab in the top bar, or `/secrets`.

## Driving it with agent-browser

Preconditions: launch.sh exported `AUTO_SECRET_KEY` (without it, the create fails with a server error), plus the baseline seed.

- **List.** Open `/secrets`. "Secret list" shows `GITHUB_TOKEN`, used by `deploy-preview` and `release-notes`.
- **Create.** In form "Create secret", fill "Name" with `VERIFY_TOKEN`, "Value" with `s3cr3t-verify` and "Description" with `verify run`, then choose "Create secret". The status reads "Created secret VERIFY_TOKEN.", and `agent-browser --session $S find text "s3cr3t-verify" text` finds nothing.
- **Rotate.** Choose "Rotate VERIFY_TOKEN", fill "New value", and choose "Save value". The status reads "Rotated VERIFY_TOKEN.".
- **Guard.** Choose "Delete GITHUB_TOKEN", then "Confirm delete GITHUB_TOKEN". The alert reads "GITHUB_TOKEN is used by deploy-preview, release-notes: remove it from them first.".
- **Delete.** "Delete VERIFY_TOKEN" → "Confirm delete VERIFY_TOKEN" → the status reads "Deleted VERIFY_TOKEN.". `curl -s localhost:5173/api/secrets` no longer lists it.
- **Proof.** `scripts/shot.sh secrets-list`, `scripts/shot.sh secrets-guard`, and save the API JSON (it never contains values).

## Gotchas

- The API never returns values, so "rotated" is proven by the status plus the `updatedAt` change in `/api/secrets`, not by reading a value.
- The guard's alert lists users in the API's order. Assert on "is used by" and the names, not the order.
