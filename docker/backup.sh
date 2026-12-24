#!/bin/sh
# One compressed dump a day, kept for 14 days.
# `backup.sh once` makes one now. `backup.sh deploy` makes one before a deploy, and keeps the last 14 of those.
set -u
DIR=/backups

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

# Old files go only after a new backup worked. Files with other names are never touched.
daily() { dump support && find "$DIR" -maxdepth 1 -name 'support-[0-9]*.dump' -mtime +13 -delete; }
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
