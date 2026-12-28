#!/usr/bin/env bash
# Runs on the server. Moves the app to another image, and back again if that doesn't work.
#
#   deploy/deploy.sh [--dry-run] ghcr.io/<owner>/<repo>:<tag>
#
# --dry-run only looks, and prints what it would do. To go back to an older version: deploy/rollback.sh
set -euo pipefail
cd "$(dirname "$0")/.."
exec </dev/null

# Always our own project, whatever the shell or .env says: nothing else on this server is touched.
export COMPOSE_PROJECT_NAME=support

STATE=.deploy
HISTORY=$STATE/deployed # One line for each deploy that worked: time, image. The last one is running now.
OVERRIDE=docker-compose.override.yml # Compose reads it by itself, so commands typed by hand use the right image too.
MARK="# Written by deploy/deploy.sh. Don't edit."
TIMEOUT=${READY_TIMEOUT:-120}
PUBLIC_TIMEOUT=${PUBLIC_TIMEOUT:-120} # The first certificate takes a moment.
CURL=${CURL:-curl}

say() { echo "[deploy] $*"; }
die() { say "ERROR: $*"; exit 1; }

dry='' migrate=1 image=''
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=1 ;;
    --skip-migrations) migrate='' ;;
    -*) die "Unknown option: $arg" ;;
    *) image=$arg ;;
  esac
done
[[ "$image" =~ ^[a-z0-9][a-z0-9._/:-]*:[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || die "Usage: deploy/deploy.sh [--dry-run] <image>:<tag>"
[ -f .env ] || die "There is no .env in $PWD"

run() { if [ -n "$dry" ]; then say "would run: ${*/#next/docker compose}"; else "$@"; fi; }

if [ -z "$dry" ]; then
  mkdir -p "$STATE"
  # Goes on writing to the log when the SSH connection is lost, so a deploy never stops halfway because of it.
  trap '' HUP
  exec > >(exec tee -p -a "$STATE/deploy.log") 2>&1
  exec 9>"$STATE/lock"
  flock -n 9 || die "Another deploy is running."
  if [ -f "$OVERRIDE" ] && [ "$(head -n 1 "$OVERRIDE")" != "$MARK" ]; then die "$OVERRIDE was not written by this script. Move its settings somewhere else first."; fi
fi

# A value from .env, without the quotes around it. Never print one: only the names are for the log.
setting() { sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" .env | tail -n 1 | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }

domain=$(setting APP_DOMAIN)
standalone=''
case ",$(setting COMPOSE_PROFILES)," in *,standalone,*) standalone=1 ;; esac

# Everything that would only go wrong halfway.
preflight() {
  local name missing='' network needed='APP_DOMAIN AUTH_URL AUTH_SECRET VAULT_KEY POSTGRES_PASSWORD DATABASE_URL'
  [ -n "$standalone" ] || needed="$needed TRAEFIK_NETWORK TRAEFIK_CERTRESOLVER"
  for name in $needed; do [ -n "$(setting "$name")" ] || missing="$missing $name"; done
  [ -z "$missing" ] || die "Not set in $PWD/.env:$missing. See DEPLOY.md. Nothing was changed."

  if [ -n "$standalone" ]; then
    docker network inspect support-standalone >/dev/null 2>&1 || run docker network create support-standalone
    return 0
  fi
  [ "$(setting AUTH_URL)" = "https://$domain" ] || die "AUTH_URL in .env must be https:// and then APP_DOMAIN ($domain). Nothing was changed."
  network=$(setting TRAEFIK_NETWORK)
  docker network inspect "$network" >/dev/null 2>&1 || die "There is no Docker network \"$network\" (TRAEFIK_NETWORK in .env). It has to be the one Traefik is on: see \"Behind an existing Traefik\" in DEPLOY.md. Nothing was changed."
  # On a shared network a service is found by its name, so two with the same name get each other's visitors.
  if docker ps -q --filter "network=$network" | xargs -r docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' | grep -v '^support/' | grep -q '/web$'; then
    say "WARNING: another project on the network \"$network\" also has a service called web. See \"A network of its own\" in DEPLOY.md."
  fi
}

images_file() { printf '%s\nservices:\n  web: { image: "%s" }\n  worker: { image: "%s" }\n' "$MARK" "$1" "$1"; }
# The new image, before it is the one in use.
next() { docker compose -f docker-compose.yml -f "$STATE/next.yml" "$@"; }

running_image() {
  local id
  id=$(docker compose ps -q web 2>/dev/null | head -n 1) || true
  if [ -n "$id" ]; then docker inspect -f '{{.Config.Image}}' "$id"; fi
}
previous=$(tail -n 1 "$HISTORY" 2>/dev/null | cut -d' ' -f2 || true)
[ -n "$previous" ] || previous=$(running_image)

start() { # image
  if [ -n "$dry" ]; then
    say "would write $1 to $OVERRIDE"
  else
    images_file "$1" >"$OVERRIDE.new" && mv "$OVERRIDE.new" "$OVERRIDE" || return 1
  fi
  run docker compose up -d --no-build
}

healthy() { docker compose exec -T web wget -qO- http://127.0.0.1:3000/api/health >/dev/null 2>&1; }
# Started after $1, or seen after $2: a heartbeat of the old worker doesn't count.
worker_alive() {
  [ "$(docker compose exec -T db psql -U support -d support -Atc \
    "select started_at >= to_timestamp($1) or last_seen_at >= to_timestamp($2) from worker_heartbeats where worker_id = 'main'" 2>/dev/null)" = t ]
}
wait_ready() { # time before the start
  local after deadline web='' worker=''
  after=$(date +%s)
  deadline=$((SECONDS + TIMEOUT))
  while [ $SECONDS -lt $deadline ]; do
    if healthy; then web=1; else web=''; fi
    if worker_alive "$1" "$after"; then worker=1; fi
    if [ -n "$web" ] && [ -n "$worker" ]; then say "The app answers and the worker is alive."; return 0; fi
    sleep 2
  done
  say "Not ready after ${TIMEOUT}s. App: $([ -n "$web" ] && echo ok || echo no answer). Worker: $([ -n "$worker" ] && echo ok || echo no heartbeat)."
  return 1
}

switched=''
finish() {
  local code=$?
  trap - EXIT
  set +e
  if [ -n "$switched" ]; then
    [ $code -ne 0 ] || code=1
    docker compose logs --tail 40 --no-color web worker >"$STATE/failed.log" 2>&1
    say "The logs of the version that failed are in $PWD/$STATE/failed.log"
    if [ -z "$previous" ]; then
      say "There is no earlier version to go back to. $image stays as it is."
    else
      say "Going back to $previous"
      local since
      since=$(date +%s)
      if start "$previous" && wait_ready "$since"; then say "$previous is running again."; else say "ERROR: $previous didn't start either. Look at: docker compose ps, docker compose logs web worker"; fi
    fi
    say "The database was NOT restored. The backup from before this deploy is in $PWD/backups"
  fi
  exit $code
}
trap finish EXIT
trap 'exit 130' INT TERM

say "$(date -u +%FT%TZ) From ${previous:-nothing} to $image${dry:+ (dry run)}"

preflight

if [ -n "$dry" ]; then
  docker compose config -q && say "The compose files are valid."
  if healthy; then say "The app answers now."; else say "The app does not answer now."; fi
  if worker_alive "$(date +%s)" "$(($(date +%s) - 90))"; then say "The worker had a heartbeat in the last 90 seconds."; else say "No worker heartbeat in the last 90 seconds."; fi
  next() { docker compose "$@"; }
else
  images_file "$image" >"$STATE/next.yml"
  next config -q
fi

say "1. Download the image"
if ! run next pull -q web worker; then
  # For a rollback while the registry is down.
  docker image inspect "$image" >/dev/null 2>&1 || die "The image could not be downloaded. Nothing was changed."
  say "The registry didn't answer. Using the copy on this server."
fi

say "2. Back up the database"
run docker compose up -d --no-recreate --wait db
run docker compose run --rm --no-deps -T backup deploy || die "The backup failed. Nothing was changed."

if [ -n "$migrate" ]; then
  say "3. Update the tables"
  # In `worker`: a second container of `web` has its labels too, so Traefik would send visitors to it.
  run next run --rm --no-deps -T worker node dist/migrate.mjs || die "The migration failed. The old version is still running."
else
  say "3. No migrations: this is a rollback"
fi

say "4. Start the new version"
since=$(date +%s)
[ -n "$dry" ] || switched=1
start "$image"

say "5. Wait for the app and the worker, up to ${TIMEOUT}s"
[ -n "$dry" ] || wait_ready "$since"

switched=''

# It reads its script once, when it starts, and compose doesn't see that the file changed.
run docker compose up -d --force-recreate --no-deps backup || say "WARNING: the backup container didn't start again. Look at: docker compose logs backup"

# Only a look from outside. The version itself works, so a certificate that isn't there yet doesn't undo it.
if [ -z "$dry" ] && [ -z "$standalone" ] && command -v "$CURL" >/dev/null; then
  say "6. Look at https://$domain, up to ${PUBLIC_TIMEOUT}s"
  deadline=$((SECONDS + PUBLIC_TIMEOUT))
  until answer=$("$CURL" -fsS --max-time 10 -o /dev/null "https://$domain/api/health" 2>&1); do
    if [ $SECONDS -ge $deadline ]; then
      say "WARNING: https://$domain doesn't answer yet: $answer"
      say "The app itself runs. See \"Check the certificate\" in DEPLOY.md."
      break
    fi
    sleep 5
  done
  [ -n "$answer" ] || say "https://$domain answers."
fi

if [ -n "$dry" ]; then
  say "would add to $HISTORY: $image"
  say "Dry run done. Nothing was changed."
else
  echo "$(date -u +%FT%TZ) $image" >>"$HISTORY"
  say "Done: $image"
fi
