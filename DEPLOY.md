# Deploy

Everything runs with Docker Compose: `db`, `web`, `worker`, `caddy`, `backup`. A server with 2 vCPU and 4 GB RAM is enough.

Run every command from the project folder.

There are two ways to run it on a server:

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
   5. waits up to 2 minutes until the app answers and the worker is alive.

If step 1, 2 or 3 fails, the old version just keeps running. If step 4 or 5 fails, the script goes back to the old version and the workflow fails. It never restores the database: the migrations stay, and the backup is there if you need it. See **Database migrations**.

On the server, the script writes these. None of them go in git:

| File | What it is |
| --- | --- |
| `.deploy/deployed` | One line for each deploy that worked: the time and the image. The last one is running now. |
| `.deploy/deploy.log` | The output of every deploy. |
| `.deploy/failed.log` | The app's logs from the last version that failed. |
| `docker-compose.override.yml` | The image to run. Compose reads it by itself, so commands typed by hand use it too. |

After a change to `Caddyfile`, also run `docker compose restart caddy` on the server.

Every deploy leaves its image on the server. To see how much space they take: `docker system df`.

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

1. Install Docker Engine with the Compose plugin: <https://docs.docker.com/engine/install/>. Then point the domain's DNS (A/AAAA) to the server and open the ports. Caddy gets the HTTPS certificate by itself. With `ufw`:
   ```sh
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw allow 443/udp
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
6. Still as the deploy user, put the settings in `/opt/support`. Copy `.env.example` from the repository to `/opt/support/.env`, fill it in, and run `chmod 600 /opt/support/.env`. Each variable is explained there. Choose `POSTGRES_PASSWORD` before the first start: the database keeps the first one. The compose files are copied by the first deploy.
7. On <https://healthchecks.io>, make a check with a period of 1 minute and a grace time of 5 minutes, and put its ping URL in `.env` as `HEALTHCHECK_PING_URL`. It tells you when the whole server is down, which the app itself can't.
8. Add the GitHub secrets above, then push to `main`, or run **Actions → Deploy → Run workflow**.
9. After the first deploy, create the first Owner on the server:
   ```sh
   cd /opt/support
   docker compose run --rm web npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"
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
2. Point the domain's DNS (A/AAAA) to the server, and open ports 80 and 443. Caddy gets the HTTPS certificate by itself.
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
   docker compose run --rm web npm run db:migrate
   docker compose run --rm web npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"
   docker compose up -d
   ```
   `owner:create` prints a link to choose your password. It works for 24 hours.
6. In the app, open **Settings**: check the timezone, fill in **Email** and **Telegram**, send a test with each, and then press **Send test alert**.

If `HEALTHCHECK_PING_URL` is set, configure that check for a period of 1 minute and a grace time of 5 minutes.

## First admin

Instead of `owner:create` and its link, `db:seed` can create the first Owner with a password from `.env`. Fill in `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME` and `SEED_ADMIN_PASSWORD` (at least 10 characters), then:

```sh
docker compose run --rm web npm run db:seed
```

It also creates the workspace, the roles and their permissions when they are missing. Running it again changes nothing for a user who exists. To set the password from `.env` and sign out that user everywhere:

```sh
docker compose run --rm web npm run db:seed -- --update-password
```

In production, generate a new password for this, never one from a local run. After seeding, empty `SEED_ADMIN_PASSWORD` in `.env` and run `docker compose up -d`, so the running containers don't keep it.

## Local run

To try everything on your own computer, with ports 80 and 443 free:

1. Copy `.env.example` to `.env` and fill it in. Use `http://localhost` for both `AUTH_URL` and `APP_DOMAIN`: Caddy then serves plain HTTP, without a certificate. The Resend, Telegram and healthchecks.io values can stay empty: the app runs, but alerts and sign-in links are not sent.
2. Run these in order:
   ```sh
   docker compose build
   docker compose up -d db
   docker compose run --rm web npm run db:migrate
   docker compose run --rm web npm run db:seed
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
docker compose run --rm web npm run db:migrate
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
   docker compose run --rm --no-deps web npm run --silent vault:keygen
   ```
2. Put it in `.env` as `VAULT_KEY`, then run `docker compose up -d`.
3. **Keep a copy somewhere else**, such as a password manager or a printed page in a safe. Not next to the backups. **If you lose the key, every password and 2FA secret is lost with it.** To restore a backup you need the key from the time of that backup.

Use another key on every server, and on your own computer.

To change the key, for example when someone who knew it leaves:

1. Make a backup, and stop the app: `docker compose exec backup sh /backup.sh once`, then `docker compose stop web worker`.
2. Make a new key, and put it in `.env` as `VAULT_KEY_NEW`. Leave `VAULT_KEY` as it is.
3. Encrypt everything again. It changes everything or nothing:
   ```sh
   docker compose run --rm web npm run vault:rotate
   ```
4. In `.env`, move the new key to `VAULT_KEY` and empty `VAULT_KEY_NEW`. Run `docker compose up -d`.
5. Keep the old key as long as you keep backups from before.

## 2FA for signing in

It is optional: anyone can turn it on under **Your account › Two-factor sign-in**, with an authenticator app and ten backup codes. An Owner can require it under **Settings › Security**, for the people who can open passwords or for everyone. They then set it up at the next page they open. It needs `VAULT_KEY`.

- **Lost phone:** sign in with a backup code, then **Your account › New phone**.
- **No backup codes either:** an Admin or Owner opens the user under **Users** and presses **Reset 2FA**.
- **The only Owner is locked out:** run this on the server:
  ```sh
  docker compose run --rm web npm run 2fa:reset -- --email you@example.com
  ```

## Backups

A compressed dump is written to `./backups` every day and kept for 14 days. The files attached to tickets are in the Docker volume `uploads`, not in the database. They are copied to `./backups/uploads` at the same time: only new ones, and one that was deleted in the app goes 14 days later. To make both now:

```sh
docker compose exec backup sh /backup.sh once
```

Every deploy also makes a dump, `backups/deploy-….dump`, without the files: a deploy never touches those. The last 14 of those stay. Files you give another name are never deleted.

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
   docker compose run --rm --user root -v ./backups/uploads:/from:ro web sh -c 'cp -r /from/. uploads/ && chown -R node:node uploads'
   ```
5. Start again. The migration covers a backup older than the code:
   ```sh
   docker compose run --rm web npm run db:migrate
   docker compose up -d
   ```

On a new server, do steps 1 to 4 of **First setup by hand**, put the dump and the folder `uploads` in `backups`, run `docker compose build` and `docker compose up -d db backup`, then continue from step 3 here.

## Locked out

After 10 wrong tries for one email, signing in pauses for 15 minutes. The login page says how long is left.

**Forgot password?** and **Email link** are only on the login page when email is set up, see **Email**. If they are there but no email arrives, look for `[auth] email failed` in the `web` logs. See **Email**.

Without email, set the Owner's password from `.env`: see `--update-password` under **First admin**.
