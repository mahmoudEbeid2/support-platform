# Deploy

Everything runs with Docker Compose: `db`, `web`, `worker`, `caddy`, `backup`. A server with 2 vCPU and 4 GB RAM is enough.

Run every command from the project folder.

## First setup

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
6. In the app, open **Settings**: check the timezone, add the Telegram chat ID, and press **Send test alert**.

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

## Update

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

## Backups

A compressed dump is written to `./backups` every day and kept for 14 days. To make one now:

```sh
docker compose exec backup sh /backup.sh once
```

They are on the same disk as the database. Copy the folder to another machine regularly, or a dead disk takes both.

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
4. Start again. The migration covers a backup older than the code:
   ```sh
   docker compose run --rm web npm run db:migrate
   docker compose up -d
   ```

On a new server, do steps 1 to 4 of **First setup**, put the dump in `backups`, run `docker compose build` and `docker compose up -d db backup`, then continue from step 3 here.

## Locked out

After 10 wrong tries for one email, signing in pauses for 15 minutes. The login page says how long is left.

**Forgot password?** and **Email link** are only on the login page when `RESEND_API_KEY` and `EMAIL_FROM` are both set in `.env`. If they are there but no email arrives, look for `[auth] email failed` in the `web` logs.

Without email, set the Owner's password from `.env`: see `--update-password` under **First admin**.
