# Deploy

Everything runs with Docker Compose, in the project `support`: `db`, `web`, `worker`, `backup`. A server with 2 vCPU and 4 GB RAM is enough.

Something has to answer on ports 80 and 443 and pass the visitors on to `web`:

- **Traefik that is already on the server** (production): our containers publish no ports, and `web` joins Traefik's network. See **Behind an existing Traefik**.
- **Our own Caddy** (a server with nothing on 80 and 443, or your own computer): the profile `standalone`. See **Standalone, with Caddy**.

Run every command from the project folder. One-off commands run in `worker`, never in `web`: Traefik would send visitors to a second `web`.

There are two ways to bring a new version to a server:

- **With GitHub Actions** (normal): a push to `main` that passes CI is deployed by itself. Do **Server setup** once.
- **By hand**: build on the server. See **First setup by hand** and **Update by hand**.

## How a deploy works

1. `.github/workflows/ci.yml` runs on every push and pull request: lint, types, tests, build. On pull requests it also builds the Docker image.
2. When CI passes on `main`, `.github/workflows/deploy.yml` builds the image and pushes it to `ghcr.io/<owner>/<repo>`, tagged with the commit SHA and `latest`.
3. It copies `docker-compose.yml`, `Caddyfile`, `docker/backup.sh` and `deploy/` to the server, and runs `deploy/deploy.sh` there. That script:
   1. downloads the new image,
   2. backs up the database to `backups/deploy-….dump`, and keeps the last 14 of those,
   3. runs the migrations,
   4. starts the new version,
   5. waits up to 2 minutes until the app answers inside its container and the worker is alive,
   6. behind Traefik: opens `https://APP_DOMAIN/api/health` for up to 2 minutes. This is only a warning, because the first certificate can take a while.

Before all of that it stops if a setting is missing in `.env`, or if the network of Traefik doesn't exist. It only touches the project `support`, never another container on the server.

If step 1, 2 or 3 fails, the old version just keeps running. If step 4 or 5 fails, the script goes back to the old version and the workflow fails. It never restores the database: the migrations stay, and the backup is there if you need it. See **Database migrations**.

On the server, the script writes these. None of them go in git:

| File | What it is |
| --- | --- |
| `.deploy/deployed` | One line for each deploy that worked: the time and the image. The last one is running now. |
| `.deploy/deploy.log` | The output of every deploy. |
| `.deploy/failed.log` | The app's logs from the last version that failed. |
| `docker-compose.override.yml` | The image to run. Compose reads it by itself, so commands typed by hand use it too. |

Standalone only: after a change to `Caddyfile`, also run `docker compose restart caddy` on the server.

Every deploy leaves its image on the server. To see how much space they take: `docker system df`.

## Behind an existing Traefik

For a server where Traefik already owns ports 80 and 443 for other projects. Nothing here changes Traefik or those projects. The example is `support.dossira.tech`.

### 1. Find the names Traefik uses

On the server:

```sh
docker ps --format '{{.Names}}  {{.Image}}  {{.Ports}}' | grep -i traefik
T=THE_NAME_FROM_THE_FIRST_COLUMN

# How it is connected. "host" means: see "A network of its own" below.
docker inspect -f '{{.HostConfig.NetworkMode}}' "$T"
# The networks it is on: TRAEFIK_NETWORK
docker inspect -f '{{range $name, $n := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$T"
# What the sites that work already use: TRAEFIK_CERTRESOLVER and TRAEFIK_ENTRYPOINT. Take the same.
docker ps -q | xargs docker inspect -f '{{range $k, $v := .Config.Labels}}{{println $k "=" $v}}{{end}}' | grep -E '^traefik.*(certresolver|entrypoints|docker\.network)' | sort -u
# The settings of Traefik itself
docker inspect -f '{{range .Args}}{{println .}}{{end}}' "$T" | grep -iE 'entrypoints|certificatesresolvers|providers|configfile'
```

If the last command shows little, the settings are in a file: `docker inspect -f '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' "$T"` shows where, usually `traefik.yml`. Look there for `entryPoints:`, `certificatesResolvers:` and `providers:`.

- `TRAEFIK_ENTRYPOINT` is the entrypoint with the address `:443`, often `websecure` or `https`.
- `TRAEFIK_HTTP_ENTRYPOINT` is the one with `:80`. Leave it empty when that entrypoint already has `http.redirections`, because then every site goes to https by itself. To see it: `curl -sI http://app.dossira.tech | head -3`.
- `providers.docker` has to be there, or Traefik doesn't read our labels.
- If the https entrypoint has `http.middlewares` with a `compress`, it must leave out `text/event-stream`, or the chat and the notifications arrive late.

#### A network of its own

Two cases need a network only for this app, with `TRAEFIK_NETWORK=support-proxy` in `.env`:

- **Traefik runs with the network mode `host`**: it reaches every network, so making one is enough.
  ```sh
  docker network create support-proxy
  ```
- **The deploy warns that another project there also has a service called `web`**: on a shared network the containers find each other by that name, so a request between the containers of the other project could reach ours. Make the network as above, and add it to Traefik's own compose file as an external network. Restarting Traefik interrupts every site for a moment. `docker network connect support-proxy "$T"` does it without a restart, but only until Traefik's container is made again.

### 2. First deploy, in this order

1. Check that the name points to this server, that Compose is there, and that no other project is called `support`:
   ```sh
   dig +short support.dossira.tech
   docker compose version
   docker compose ls -a
   ```
2. Make the user, the folder and the SSH key, and let the server download the image: steps 2 to 5 of **Server setup**. Don't install Docker again, and don't change the firewall except as in **Firewall** below.
3. As the deploy user (`sudo -iu deploy`), make `.env`. The secrets are made here, on the server. Never copy them from your own computer. Fill in the first two lines with what you found:
   ```sh
   cd /opt/support
   TRAEFIK_NETWORK=FILL_IN
   TRAEFIK_CERTRESOLVER=FILL_IN
   DOMAIN=support.dossira.tech
   [ -e .env ] && echo "STOP: there is already a .env" || (
     umask 077
     DB=$(openssl rand -hex 24)
     cat > .env <<EOF
   POSTGRES_PASSWORD=$DB
   DATABASE_URL=postgres://support:$DB@support-db:5432/support
   AUTH_SECRET=$(openssl rand -base64 32)
   AUTH_URL=https://$DOMAIN
   APP_DOMAIN=$DOMAIN
   VAULT_KEY=$(openssl rand -base64 32)
   TRAEFIK_NETWORK=$TRAEFIK_NETWORK
   TRAEFIK_CERTRESOLVER=$TRAEFIK_CERTRESOLVER
   TRAEFIK_ENTRYPOINT=websecure
   TRAEFIK_HTTP_ENTRYPOINT=
   HEALTHCHECK_PING_URL=
   EOF
   )
   ```
   Then `nano .env` for the rest: another entrypoint, and the ping URL (step 7 of **Server setup**). `.env.example` explains every name. Email, Telegram and push are set in the app later.
4. **Save `VAULT_KEY` outside the server now**, for example in a password manager: `grep ^VAULT_KEY= .env`. Without it the saved passwords can never be opened again, also not from a backup.
5. Add the **GitHub secrets**, then push to `main`, or run **Actions → Deploy → Run workflow**. It copies the compose file and the scripts, and runs `deploy/deploy.sh`.

   Or by hand, when the files are in `/opt/support` and the image is on ghcr.io:
   ```sh
   deploy/deploy.sh --dry-run ghcr.io/OWNER/REPO:COMMIT_SHA
   deploy/deploy.sh ghcr.io/OWNER/REPO:COMMIT_SHA
   ```
   Either way, that is `docker compose pull`, a backup, the migrations in a container of their own, and `docker compose up -d`, in that order. It also writes down which image to run, so prefer it over typing those one by one.
6. Create the first Owner. It prints a link to choose your password, and the link works for 24 hours:
   ```sh
   docker compose run --rm worker npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"
   ```
7. Open <https://support.dossira.tech>, sign in, and go on with step 10 of **Server setup**.

### 3. Check the certificate

```sh
curl -sSI https://support.dossira.tech/api/health | head -1
echo | openssl s_client -connect support.dossira.tech:443 -servername support.dossira.tech 2>/dev/null | openssl x509 -noout -issuer -dates
docker logs --since 1h "$T" 2>&1 | grep -iE 'support\.dossira|acme|certificate' | tail -20
```

The issuer should be Let's Encrypt. Traefik asks for the certificate when it first sees the container, and that takes up to a minute or two.

| What you see | What it is |
| --- | --- |
| The issuer is `TRAEFIK DEFAULT CERT` | There is no certificate yet. The Traefik log says why. |
| `nonexistent certificate resolver` or `non-existent resolver` in the log | `TRAEFIK_CERTRESOLVER` is not the exact name. Correct it in `.env`, then `docker compose up -d`. |
| `DNS problem`, `NXDOMAIN` or `unauthorized` in the log | The A record, or an AAAA record that points somewhere else, isn't this server. Port 80 must be open for the HTTP challenge. |
| `rateLimited` in the log | Too many failed tries. Correct the reason and wait for the time in the message. |
| `404 page not found` | Traefik has no route: `web` is not healthy (`docker compose ps`), `TRAEFIK_ENTRYPOINT` is wrong, or Traefik doesn't read Docker labels. |
| `Bad Gateway` or `Gateway Timeout` | Traefik isn't on `TRAEFIK_NETWORK`. |

After a correction, `docker compose up -d` makes `web` again with the new labels, and Traefik tries again. Traefik itself needs no restart.

### Firewall

Only 22, 80 and 443 are open: `sudo ufw status`. This app publishes no port at all, so Postgres can't be reached from outside. Check it: `docker compose ps --format '{{.Service}} {{.Ports}}'` must show no `0.0.0.0:`. Keep it like that: a port that Docker publishes goes around `ufw`.

### Good to know

- **Visitor addresses:** the app believes `X-Forwarded-For` only from its own Docker networks, where Traefik is, and takes the last address in it. Other containers on Traefik's network could still send a false one. To trust only Traefik, set `TRUSTED_PROXIES` to its address (`docker inspect -f '{{json .NetworkSettings.Networks}}' "$T"`). That address can change when Traefik's container is made again, and then everyone seems to come from one address until you correct it.
- **Large files on a slow connection:** Traefik 3 stops a request that takes longer than 60 seconds to arrive (`respondingTimeouts.readTimeout` of the entrypoint). 20 MB in that time needs about 3 Mbit/s.
- **Backups** go to `/opt/support/backups`, on this same disk: see **Backups** and **Restore**. Copy that folder to another machine, and keep `VAULT_KEY` somewhere else than the backups.

## Standalone, with Caddy

For a server where ports 80 and 443 are free. Caddy gets the certificate by itself. Leave the `TRAEFIK_` names in `.env` empty, and set `COMPOSE_PROFILES=standalone`. Then every command in this guide, and `deploy/deploy.sh`, includes Caddy. Without that line, add `--profile standalone` after `docker compose` when you start or stop things.

`web` needs its second network here too, an empty one. The deploy script makes it; by hand, once:

```sh
docker network create support-standalone
```

**A server that already ran with Caddy before this version:** add `COMPOSE_PROFILES=standalone` to `.env` before the next deploy. Without it the deploy stops, and changes nothing.

## Database migrations

**Every migration must be backward compatible with the previous release**, because a rollback doesn't revert migrations: the old version then runs on the new tables.

- **Expand first:** add tables, and columns that are nullable or have a default.
- **Remove later:** drop an old column only in a later release than the one that stopped using it. To rename a column, add a new one, copy the data, and drop the old one in a later release.

After a release that drops something, don't roll back further than the release just before it. The full rules are in `AGENTS.md`.

## GitHub secrets

In the repository: **Settings → Environments → New environment**, named `production`. Add these there, under **Environment secrets**. To approve every deploy yourself, turn on **Required reviewers** in the same place, and under **Deployment branches** allow only `main`.

| Secret | What it is | Where to get it |
| --- | --- | --- |
| `DEPLOY_HOST` | The server's IP address or name | Your hosting provider |
| `DEPLOY_USER` | The user for deploys, e.g. `deploy` | Step 2 of **Server setup** |
| `DEPLOY_PATH` | The folder on the server, e.g. `/opt/support` | Step 2 of **Server setup** |
| `DEPLOY_SSH_KEY` | The **private** key, the whole file with its first and last line | Step 3 of **Server setup** |
| `DEPLOY_HOST_KEY` | The server's own public key, so the workflow only talks to the real server | Step 4 of **Server setup** |
| `DEPLOY_PORT` | Optional. Only when SSH is not on port 22 | Your SSH settings |

Pushing the image needs no secret: GitHub gives the workflow its own token. The app's `.env` stays **only on the server**, never in GitHub.

## Server setup

Once for each server. It needs an x86-64 (amd64) processor, 2 vCPU and 4 GB RAM. Do steps 1 to 4 as a user with `sudo`.

1. Install Docker Engine with the Compose plugin: <https://docs.docker.com/engine/install/>. Then point the domain's DNS (A/AAAA) to the server and open the ports. With `ufw`:
   ```sh
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw allow 443/udp   # standalone only
   sudo ufw enable
   ```
   If your provider has its own firewall, open the same ports there.
2. Create the user and its folder. It has no password and no `sudo`:
   ```sh
   sudo adduser --disabled-password --gecos "" deploy
   sudo usermod -aG docker deploy
   sudo install -d -o deploy -g deploy -m 750 /opt/support
   sudo install -d -o deploy -g deploy -m 700 /opt/support/backups
   ```
   The `docker` group is needed to start containers, and it is as strong as root on this server. So use this key for nothing else, and keep it only in GitHub.
3. On **your own computer**, make a key only for this, without a passphrase:
   ```sh
   ssh-keygen -t ed25519 -N "" -C "github-deploy" -f support_deploy
   ```
   Put `support_deploy` (the private one) in the secret `DEPLOY_SSH_KEY`. Add `support_deploy.pub` on the server, with `restrict` before it, so the key can run commands but not open tunnels:
   ```sh
   sudo install -d -o deploy -g deploy -m 700 /home/deploy/.ssh
   echo 'restrict PASTE_THE_PUBLIC_KEY_LINE_HERE' | sudo tee -a /home/deploy/.ssh/authorized_keys
   sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
   sudo chmod 600 /home/deploy/.ssh/authorized_keys
   ```
   Then delete `support_deploy` from your computer, or keep it in a password manager.
4. Get the server's public key for `DEPLOY_HOST_KEY`. On your own computer, with the same address as in `DEPLOY_HOST` (add `-p` and the port if it isn't 22):
   ```sh
   ssh-keyscan -t ed25519 YOUR_SERVER
   ```
   Copy the line that doesn't start with `#`. To be sure it is your server, compare the output of `ssh-keyscan -t ed25519 YOUR_SERVER | ssh-keygen -lf -` with this on the server: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.
5. Let the server download the image. On GitHub: **Settings → Developer settings → Personal access tokens → Tokens (classic)**, with only the scope `read:packages`. Then on the server, as the deploy user (`sudo -iu deploy`):
   ```sh
   docker login ghcr.io -u YOUR_GITHUB_NAME
   ```
   Paste the token when it asks for a password. Docker keeps it in `/home/deploy/.docker/config.json`. When the token expires, deploys fail at step 1 until you do this again. If the package is public, skip this step.
6. Still as the deploy user, put the settings in `/opt/support`. Copy `.env.example` from the repository to `/opt/support/.env`, fill it in, and run `chmod 600 /opt/support/.env`. Each variable is explained there. Behind Traefik, use step 3 of **First deploy** above instead. Choose `POSTGRES_PASSWORD` before the first start: the database keeps the first one. The compose files are copied by the first deploy.
7. On <https://healthchecks.io>, make a check with a period of 1 minute and a grace time of 5 minutes, and put its ping URL in `.env` as `HEALTHCHECK_PING_URL`. It tells you when the whole server is down, which the app itself can't.
8. Add the GitHub secrets above, then push to `main`, or run **Actions → Deploy → Run workflow**.
9. After the first deploy, create the first Owner on the server:
   ```sh
   cd /opt/support
   docker compose run --rm worker npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"
   ```
   It prints a link to choose your password. It works for 24 hours.
10. In the app, open **Settings**: check the timezone, fill in **Email** and **Telegram**, send a test with each, and then press **Send test alert**.

**A server that already runs the app, set up by hand:** use its folder as `DEPLOY_PATH`, and give it to the deploy user with `sudo chown -R deploy:deploy`, but not the files inside `backups` (they belong to root, and that is fine). The database stays, because the Compose project keeps its name. Skip step 9.

## Roll back

From GitHub: **Actions → Deploy → Run workflow**, with the commit SHA in **tag**. Or on the server, as the deploy user:

```sh
cd /opt/support
deploy/rollback.sh              # shows the last versions
deploy/rollback.sh COMMIT_SHA
```

Both make a backup first, run no migrations, and don't restore the database. To see what would happen without changing anything: `deploy/rollback.sh --dry-run COMMIT_SHA`.

Only if the data itself is broken, see **Restore**, with the `backups/deploy-….dump` from before the bad deploy.

## First setup by hand

1. Install Docker Engine with the Compose plugin.
2. Point the domain's DNS (A/AAAA) to the server, and open ports 80 and 443. Then do step 1 of **Behind an existing Traefik**, or read **Standalone, with Caddy**.
3. Copy the project to the server, then create the settings file:
   ```sh
   cp .env.example .env
   chmod 600 .env
   ```
   Fill in `.env`. Each variable is explained there. Choose `POSTGRES_PASSWORD` before the first start: the database keeps the first one.
4. Let the backup container write its files:
   ```sh
   mkdir -p backups && chmod 700 backups
   ```
5. Build, create the tables, and create the first Owner:
   ```sh
   docker compose build
   docker compose run --rm worker npm run db:migrate
   docker compose run --rm worker npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"
   docker compose up -d
   ```
   `owner:create` prints a link to choose your password. It works for 24 hours.
6. In the app, open **Settings**: check the timezone, fill in **Email** and **Telegram**, send a test with each, and then press **Send test alert**.

If `HEALTHCHECK_PING_URL` is set, configure that check for a period of 1 minute and a grace time of 5 minutes.

## First admin

Instead of `owner:create` and its link, `db:seed` can create the first Owner with a password from `.env`. Fill in `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME` and `SEED_ADMIN_PASSWORD` (at least 10 characters), then:

```sh
docker compose run --rm worker npm run db:seed
```

It also creates the workspace, the roles and their permissions when they are missing. Running it again changes nothing for a user who exists. To set the password from `.env` and sign out that user everywhere:

```sh
docker compose run --rm worker npm run db:seed -- --update-password
```

In production, generate a new password for this, never one from a local run. After seeding, empty `SEED_ADMIN_PASSWORD` in `.env` and run `docker compose up -d`, so the running containers don't keep it.

## Local run

To try everything on your own computer, with ports 80 and 443 free:

1. Copy `.env.example` to `.env` and fill it in. Use `http://localhost` for both `AUTH_URL` and `APP_DOMAIN`, and `COMPOSE_PROFILES=standalone`: Caddy then serves plain HTTP, without a certificate. Once: `docker network create support-standalone`. The Resend, Telegram and healthchecks.io values can stay empty: the app runs, but alerts and sign-in links are not sent.
2. Run these in order:
   ```sh
   docker compose build
   docker compose up -d db
   docker compose run --rm worker npm run db:migrate
   docker compose run --rm worker npm run db:seed
   docker compose up -d
   docker compose ps
   ```
3. Open <http://localhost> and sign in with the seeded admin.

`docker compose stop` stops it and keeps the data. Never reuse a local `.env` in production: generate `POSTGRES_PASSWORD`, `AUTH_SECRET` and the admin password again there.

## Update by hand

Not on a server that GitHub deploys to: there, `docker-compose.override.yml` chooses the image.

```sh
git pull
docker compose build
docker compose exec backup sh /backup.sh once
docker compose run --rm worker npm run db:migrate
docker compose up -d
```

Migrations never run on start. `db:migrate` is safe to run again.

After a change to `.env`, run `docker compose up -d`: it recreates the containers that use it.

## Logs and status

```sh
docker compose ps
docker compose logs -f --tail 100 web worker
docker compose logs backup
```

The **Jobs** page shows every run, its duration and its errors.

## Email

The easy way is in the app: **Settings › Email**, for Resend, SMTP or both. It needs `VAULT_KEY` on the server, because the SMTP password and the Resend key are saved encrypted. Nobody can read them back. Saving asks for your own password again. The web app uses a change at once, and the worker within 10 seconds, so nothing has to be restarted. **Send test email** says in plain words what is wrong.

The values in `.env` stay as a fallback for every field that is empty in the app:

- **Resend:** `RESEND_API_KEY`, and `EMAIL_FROM` for the sender.
- **SMTP:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASSWORD`. `SMTP_SECURE` is optional: `true` for port 465, `false` for 587. `SMTP_FROM` is only for an SMTP server that needs another sender than `EMAIL_FROM`.

After changing `.env`, run `docker compose up -d`. The connection to an SMTP server is always encrypted, unless someone chooses the security "None" in the app.

A saved password only goes to the server it was typed for: another host needs the password again.

With both providers, the second one sends when the first one fails. "Send with this first" chooses the order. Until someone chooses there, `EMAIL_PROVIDER` decides (`resend` or `smtp`), and without it Resend goes first.

The Telegram bot works the same way: **Settings › Telegram**, with `TELEGRAM_BOT_TOKEN` as the fallback.

Push notifications need two keys (VAPID). An Owner makes them once under **Settings › Notifications › Push notifications**. `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` in `.env` are the fallback. Everyone then turns push on for their own phone or computer under **Your account › This device**. It needs https (or `http://localhost`), and `VAULT_KEY`. With new keys, every device has to be turned on again.

An alert is not sent again when nobody can know whether it arrived, for example when the connection to the SMTP server breaks after it got the whole email. Then it is marked as failed, with that reason.

## Vault key

Passwords and 2FA secrets are encrypted in the database. The key is `VAULT_KEY` in `.env`, and nowhere else: not in the database, not in git, not in the backups. Without it the app runs, but the vault can't be used.

1. Make a key. It is only printed, nothing is saved:
   ```sh
   docker compose run --rm --no-deps worker npm run --silent vault:keygen
   ```
2. Put it in `.env` as `VAULT_KEY`, then run `docker compose up -d`.
3. **Keep a copy somewhere else**, such as a password manager or a printed page in a safe. Not next to the backups. **If you lose the key, every password and 2FA secret is lost with it.** To restore a backup you need the key from the time of that backup.

Use another key on every server, and on your own computer.

To change the key, for example when someone who knew it leaves:

1. Make a backup, and stop the app: `docker compose exec backup sh /backup.sh once`, then `docker compose stop web worker`.
2. Make a new key, and put it in `.env` as `VAULT_KEY_NEW`. Leave `VAULT_KEY` as it is.
3. Encrypt everything again. It changes everything or nothing:
   ```sh
   docker compose run --rm worker npm run vault:rotate
   ```
4. In `.env`, move the new key to `VAULT_KEY` and empty `VAULT_KEY_NEW`. Run `docker compose up -d`.
5. Keep the old key as long as you keep backups from before.

## 2FA for signing in

It is optional: anyone can turn it on under **Your account › Two-factor sign-in**, with an authenticator app and ten backup codes. An Owner can require it under **Settings › Security**, for the people who can open passwords or for everyone. They then set it up at the next page they open. It needs `VAULT_KEY`.

- **Lost phone:** sign in with a backup code, then **Your account › New phone**.
- **No backup codes either:** an Admin or Owner opens the user under **Users** and presses **Reset 2FA**.
- **The only Owner is locked out:** run this on the server:
  ```sh
  docker compose run --rm worker npm run 2fa:reset -- --email you@example.com
  ```

## Backups

A compressed dump is written to `./backups` every day and kept for 14 days. The files attached to tickets are in the Docker volume `uploads`, not in the database. They are copied to `./backups/uploads` at the same time: only new ones, and one that was deleted in the app goes 14 days later. To make both now:

```sh
docker compose exec backup sh /backup.sh once
```

Every deploy also makes a dump, `backups/deploy-….dump`, without the files: a deploy never touches those. The last 14 of those stay. Files you give another name are never deleted.

When an Owner deletes an archived site for good, the `backup` container first writes `backups/deleted-<domain>-….dump`, the whole database, and `backups/deleted-<domain>-….json`, only what we had of that site and without passwords. Nothing is deleted before both are there. These two are never removed by themselves, so delete old ones by hand when nobody needs them. The files attached to the site stay in `backups/uploads` for 14 days. If a deletion says "The backup didn't come", look at `docker compose logs backup`.

The backups are on the same disk as the database. Copy the folder to another machine regularly, or a dead disk takes both.

## Restore

This replaces the current database with the backup. Anything newer than the backup is lost, so step 2 saves the current state first.

1. Stop everything that uses the database:
   ```sh
   docker compose stop web worker
   ```
2. Save the current state, then choose a file:
   ```sh
   docker compose exec backup sh /backup.sh once
   ls -l backups
   ```
3. Restore it, with the real file name:
   ```sh
   docker compose exec backup dropdb --force support
   docker compose exec backup createdb support
   docker compose exec backup pg_restore --exit-on-error --no-owner -d support /backups/support-YYYYMMDD-HHMMSS.dump
   ```
4. Only if the attached files are gone too, as on a new server: put them back. It adds what is missing and deletes nothing.
   ```sh
   docker compose run --rm --user root -v ./backups/uploads:/from:ro worker sh -c 'cp -r /from/. uploads/ && chown -R node:node uploads'
   ```
5. Start again. The migration covers a backup older than the code:
   ```sh
   docker compose run --rm worker npm run db:migrate
   docker compose up -d
   ```

On a new server, do steps 1 to 4 of **First setup by hand**, put the dump and the folder `uploads` in `backups`, run `docker compose build` and `docker compose up -d db backup`, then continue from step 3 here.

## Locked out

After 10 wrong tries for one email, signing in pauses for 15 minutes. The login page says how long is left.

**Forgot password?** and **Email link** are only on the login page when email is set up, see **Email**. If they are there but no email arrives, look for `[auth] email failed` in the `web` logs. See **Email**.

Without email, set the Owner's password from `.env`: see `--update-password` under **First admin**.
