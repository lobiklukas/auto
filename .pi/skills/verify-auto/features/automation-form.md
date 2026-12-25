# Automation form

Create and edit share one form ("Create automation" / "Edit automation") with a live preview beside it. Its
sections are Trigger (HTTP with an optional token secret, Sentry with filters, or a schedule; only the chosen
one's fields show), Workflow (repository, folder, branch, name), Secrets and variables, and Runs (concurrency,
max attempts, dedupe, notifications, enabled), which starts folded to one line. The preview says what the
automation does, shows its `automation.json` and the CLI command that applies it, and holds the submit.

## Sub-features

- `form-validate`: an empty submit shows "Name is required" and "Repository is required" with `aria-invalid`.
- `form-create`: a valid submit creates the automation, toasts "Created X" and opens `/automations/<id>`.
- `first-event`: until an HTTP or Sentry automation's first event, its page puts the webhook first with a
  `[data-first-event]` status (`Waiting`, `Checking`, `Refused`, then `Arrived`) that follows without a reload.
- `form-env`: "Add variable" adds a KEY/value row; the key is validated.
- `form-name`: a new automation is named after its repository until "Name" is typed in.
- `form-secrets`: "Add a secret" binds one as a row; "Env name for X" renames the variable, "Remove X" unbinds it.
- `form-new-secret`: "New secret…" in any secret select opens a sheet; the created secret lands where it was asked for.
- `form-sentry`: the "Sentry" radio shows client secret, API token and "Add filters"; a blank filter matches everything.
- `form-schedule`: the "Schedule" radio offers Hourly, Daily, Weekly or Cron, and the preview lists "Next runs".
- `form-preview`: the tabs "What it does", "automation.json" and "CLI" follow what is typed.
- `form-edit`: the edit page loads the current values and "Save automation" updates them.

## How to get to it (user POV)

- "New automation" in the Automations page header, or `/automations/new`.
- "Edit X" on the automation's page, the row menu "More actions for X" → "Edit X", or `/automations/<id>/edit`.

## Driving it with agent-browser

Preconditions: the baseline seed (the secrets exist).

- **Validate.** Open `/automations/new` and choose "Create automation" with nothing filled. "Name is required" and "Repository is required" show; `agent-browser --session $S get attr '#automation-name' aria-invalid` returns `true`.
- **Create.** Fill "Name" with `verify-form` and "Repository" with `examples/hello-auto`, choose "Add variable", and fill "Variable 1 key" `GREETING` and "Variable 1 value" `ciao`. Choose `GITHUB_TOKEN` in "Add a secret" and fill "Env name for GITHUB_TOKEN" `GH_TOKEN`. Choose "Create automation". The toast "Created verify-form" appears and the page `/automations/aut_…` has the h1 `verify-form` and `GREETING = ciao` under Environment.
- **Edit to Sentry.** Choose "Edit verify-form", then choose the radio "Sentry". Select "Client secret" `SENTRY_CLIENT_SECRET` and "API token" `SENTRY_AUTH_TOKEN`, and choose "Save automation". The toast "Saved verify-form" appears, and the page's `[data-trigger="sentry"]` reads "Sentry".
- **Second view.** `curl -s localhost:5173/api/automations` shows `verify-form` with `trigger.kind: "sentry"` and `secrets: [{secret:"GITHUB_TOKEN",env:"GH_TOKEN"}]`.
- **Cleanup.** Delete `verify-form`: on `/automations` choose "More actions for verify-form" → "Delete verify-form" → "Confirm delete verify-form".
- **Proof.** `scripts/shot.sh form-new`, `scripts/shot.sh form-edit-sentry`, and save the API JSON.

## Gotchas

- Labels repeat across sections ("Name" also exists under secrets on other pages). Use `--exact` and scope to the form.
- A Sentry trigger without its two secrets cannot be saved: the alert names the missing one.
- A Sentry automation's hook needs a signed body. Prove it runs through "Run now" (a manual run), not curl.
