#!/usr/bin/env bash
# Replaces the database with a backup: sudo deploy/restore.sh /var/backups/holdfast/<file>
# What is there now is backed up first, so this can be undone the same way.
set -euo pipefail

file=${1:?Usage: restore.sh <backup file>}
database=${HOLDFAST_DATABASE:-holdfast}
here=$(cd "$(dirname "$0")" && pwd)
in_postgres() { docker exec -i holdfast-postgres-1 "$@"; }
services() { [[ -n ${HOLDFAST_NO_SERVICES:-} ]] || systemctl "$1" holdfast-worker holdfast-api; }

in_postgres pg_restore --list <"$file" >/dev/null # stop here if the file is damaged

# Restored next to the current database first. If anything fails, nothing has changed yet.
in_postgres dropdb -U holdfast --if-exists "${database}_restoring"
in_postgres createdb -U holdfast "${database}_restoring"
in_postgres pg_restore -U holdfast --exit-on-error --no-owner -d "${database}_restoring" <"$file"

services stop
trap 'services start' EXIT
"$here/backup.sh"
in_postgres dropdb -U holdfast --force "$database"
in_postgres psql -U holdfast -d postgres -qc "ALTER DATABASE \"${database}_restoring\" RENAME TO \"$database\""
echo "[holdfast] restored $file"
