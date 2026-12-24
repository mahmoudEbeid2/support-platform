#!/usr/bin/env bash
# Runs on the server. Goes back to a version that was deployed before.
#
#   deploy/rollback.sh                    shows the last versions
#   deploy/rollback.sh [--dry-run] <tag>  the tag is the commit SHA
#
# The database stays as it is: a backup is made first, but nothing is restored and no migration runs.
set -euo pipefail
cd "$(dirname "$0")/.."

HISTORY=.deploy/deployed
dry=()
if [ "${1:-}" = --dry-run ]; then dry=(--dry-run); shift; fi

if [ ! -s "$HISTORY" ]; then echo "Nothing was deployed here with deploy/deploy.sh yet." >&2; exit 1; fi
if [ $# -ne 1 ]; then
  echo "Deployed here, the newest last:"
  tail -n 10 "$HISTORY"
  echo "Usage: deploy/rollback.sh [--dry-run] <tag>"
  exit 2
fi
[[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || { echo "This is not a tag: $1" >&2; exit 2; }

current=$(tail -n 1 "$HISTORY" | cut -d' ' -f2)
exec bash deploy/deploy.sh "${dry[@]}" --skip-migrations "${current%:*}:$1"
