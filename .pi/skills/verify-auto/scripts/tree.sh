#!/usr/bin/env bash
# Prints <pid> and every descendant pid (parents first). Sourced-free helper for
# doctor.sh and cleanup.sh: alchemy/mise put children in their own process groups,
# so ownership and teardown follow the parent chain, not the pgid.
#   tree.sh <pid>
set -uo pipefail
table=$(ps -ax -o pid=,ppid=)
walk() {
  echo "$1"
  for child in $(awk -v p="$1" '$2==p {print $1}' <<<"$table"); do walk "$child"; done
}
walk "$1"
