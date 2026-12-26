#!/usr/bin/env bash
# Saves the database to /var/backups/holdfast and keeps the newest 14 copies.
# These are on the same server, so also copy them somewhere else from time to time.
set -euo pipefail
umask 077

directory=${HOLDFAST_BACKUPS:-/var/backups/holdfast}
database=${HOLDFAST_DATABASE:-holdfast}
in_postgres() { docker exec -i holdfast-postgres-1 "$@"; }

mkdir -p "$directory"
file="$directory/holdfast-$(date -u +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$file.partial"' EXIT

in_postgres pg_dump -U holdfast --format=custom "$database" >"$file.partial"
# A backup that can't be read is worse than none, because you find out too late.
in_postgres pg_restore --list <"$file.partial" >/dev/null
mv "$file.partial" "$file"
echo "[holdfast] saved $file ($(du -h "$file" | cut -f1))"

# The date is in the name, so sorting by name sorts by age.
find "$directory" -name 'holdfast-*.dump' | sort -r | tail -n +15 | while read -r old; do
  rm -- "$old"
done
