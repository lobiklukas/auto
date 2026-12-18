#!/bin/sh
# A compose project named auto-<runId> (or auto-<runId>-<suffix>) is removed with the run.
set -eu
project="auto-$AUTO_RUN_ID"
docker compose --project-name "$project" --file .auto/compose.yml up --detach --quiet-pull
docker compose --project-name "$project" --file .auto/compose.yml ps --format '{{.Service}} {{.State}}'
echo "started compose project $project"
