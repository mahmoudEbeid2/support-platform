#!/bin/sh
# One compressed dump a day, kept for 14 days. `backup.sh once` makes one now.
set -u
DIR=/backups

dump() {
  file="$DIR/support-$(date -u +%Y%m%d-%H%M%S).dump"
  # Written under another name first: a file called .dump is always complete.
  if pg_dump -Fc -f "$file.part" && mv "$file.part" "$file"; then
    echo "[backup] $file ($(du -h "$file" | cut -f1))"
    # Old files go only after a new backup worked.
    find "$DIR" -maxdepth 1 -name 'support-*.dump' -mtime +13 -delete
  else
    echo "[backup] FAILED" >&2
    rm -f "$file.part"
    return 1
  fi
}

[ "${1:-}" = once ] && { dump; exit $?; }

while true; do
  # Looks at the files, not a timer, so a restart neither skips nor repeats a day.
  if [ -z "$(find "$DIR" -maxdepth 1 -name 'support-*.dump' -mmin -1430)" ]; then
    dump || true
  fi
  sleep 600 &
  wait $!
done
