#!/bin/sh
# One compressed dump a day, kept for 14 days, and a copy of the uploaded files.
# `backup.sh once` makes one now. `backup.sh deploy` makes one before a deploy, and keeps the last 14 of those.
set -u
DIR=/backups
UPLOADS=/uploads

dump() {
  file="$DIR/$1-$(date -u +%Y%m%d-%H%M%S).dump"
  # Written under another name first: a file called .dump is always complete.
  if pg_dump -Fc -f "$file.part" && mv "$file.part" "$file"; then
    echo "[backup] $file ($(du -h "$file" | cut -f1))"
  else
    echo "[backup] FAILED" >&2
    rm -f "$file.part"
    return 1
  fi
}

# Uploaded files never change, so only new ones are copied. Small copies of pictures (.thumb) are made again when needed. The others get a new date,
# and one that was deleted in the app keeps its old date and goes after 14 days.
uploads() {
  list=$(mktemp) || return 1
  [ -d "$UPLOADS" ] && (cd "$UPLOADS" && find . -type f ! -name '*.part' ! -name '*.thumb') >"$list"
  if [ ! -s "$list" ]; then
    # Nothing there: also when the volume is not mounted. So nothing is deleted either.
    rm -f "$list"
    return 0
  fi
  new=0
  failed=0
  while read -r f; do
    to="$DIR/uploads/$f"
    if [ -f "$to" ]; then
      touch "$to" || failed=1
    elif mkdir -p "$(dirname "$to")" && cp "$UPLOADS/$f" "$to.part" && mv "$to.part" "$to"; then
      new=$((new + 1))
    # It may have been deleted in the app a moment ago.
    elif [ -f "$UPLOADS/$f" ]; then
      failed=1
    fi
  done <"$list"
  rm -f "$list"
  if [ "$failed" = 1 ]; then
    echo "[backup] uploads FAILED" >&2
    return 1
  fi
  find "$DIR/uploads" -type f -mtime +13 -delete
  echo "[backup] uploads: $new new, $(du -sh "$DIR/uploads" | cut -f1) in all"
}

# Old files go only after a new backup worked. Files with other names are never touched.
daily() {
  uploads
  copied=$?
  dump support && find "$DIR" -maxdepth 1 -name 'support-[0-9]*.dump' -mtime +13 -delete && return "$copied"
}
before_deploy() {
  dump deploy || return 1
  find "$DIR" -maxdepth 1 -name 'deploy-[0-9]*.dump' | sort -r | tail -n +15 | while read -r old; do rm -f "$old"; done
}

sql() { psql -XAtq -v ON_ERROR_STOP=1 -v FETCH_COUNT=20 "$@"; }

# An Owner deletes a site for good: the app writes down what it wants, and deletes nothing before this says `ready`.
# The snapshot, the uploaded files and the dump, in that order. These files have their own names, so they are never removed here.
site_files() { # id, name
  rm -f "$DIR/$2.json.part"
  sql -o "$DIR/$2.json.part" -c "select body from site_deletion_parts where deletion_id = '$1' order by position" && [ -s "$DIR/$2.json.part" ] || return 1
  sql -c "delete from site_deletion_parts where deletion_id = '$1'" && uploads || return 1
  pg_dump -Fc -f "$DIR/$2.dump.part" && mv "$DIR/$2.json.part" "$DIR/$2.json" && mv "$DIR/$2.dump.part" "$DIR/$2.dump"
}
site_deletions() {
  # Nothing to say when the table isn't there yet, or the database is away for a moment.
  row=$(sql -c "select id || ' ' || file_name from site_deletions where status = 'backup' order by created_at limit 1" 2>/dev/null) || return 0
  [ -n "$row" ] || return 0
  id=${row%% *}
  name=${row#* }
  case "$id" in *[!a-f0-9-]*) return 1 ;; esac
  case "$name" in *[!a-z0-9.-]* | .*) return 1 ;; esac
  if site_files "$id" "$name"; then
    echo "[backup] $DIR/$name.dump and .json, before the site is deleted"
    sql -c "update site_deletions set status = 'ready', updated_at = now() where id = '$id' and status = 'backup'"
  else
    echo "[backup] FAILED for $name" >&2
    rm -f "$DIR/$name.json.part" "$DIR/$name.dump.part"
    sql -c "update site_deletions set status = 'failed', error = 'The backup failed.', updated_at = now() where id = '$id' and status = 'backup'"
  fi
}

case "${1:-}" in
  once) daily; exit $? ;;
  deploy) before_deploy; exit $? ;;
  sites) site_deletions; exit $? ;;
  "") ;;
  *) echo "Usage: backup.sh [once|deploy|sites]" >&2; exit 2 ;;
esac

while true; do
  # Looks at the files, not a timer, so a restart neither skips nor repeats a day.
  if [ -z "$(find "$DIR" -maxdepth 1 -name 'support-[0-9]*.dump' -mmin -1430)" ]; then
    daily || true
  fi
  # Ten minutes, and every five seconds a look whether someone waits for a backup.
  n=0
  while [ $n -lt 120 ]; do
    site_deletions || true
    sleep 5 &
    wait $!
    n=$((n + 1))
  done
done
