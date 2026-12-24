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

case "${1:-}" in
  once) daily; exit $? ;;
  deploy) before_deploy; exit $? ;;
  "") ;;
  *) echo "Usage: backup.sh [once|deploy]" >&2; exit 2 ;;
esac

while true; do
  # Looks at the files, not a timer, so a restart neither skips nor repeats a day.
  if [ -z "$(find "$DIR" -maxdepth 1 -name 'support-[0-9]*.dump' -mmin -1430)" ]; then
    daily || true
  fi
  sleep 600 &
  wait $!
done
