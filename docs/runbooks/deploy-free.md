# Deploying Saqrih One on free tiers

This is a setup for a **staging or pilot** environment, using free services only. Treat it as a trial run, not a production launch. Production WPS exports stay switched off.

| Part | Where | Free tier |
| --- | --- | --- |
| Web app (`apps/web`), service `web`, public at `/` | **Vercel** (Hobby), from `vercel.json` | Built from GitHub `main` |
| API (`apps/api`), service `api`, **internal** | **Vercel**, same project | The web service reaches it through the `API_URL` binding |
| PostgreSQL | **Neon** | 0.5 GB |
| Worker, Keycloak (sign-in), ClamAV (file scanning), HTTPS | **One always-free virtual machine**: Oracle Cloud Always Free, Ampere A1 | `infra/free-server/docker-compose.yml` |
| Files (documents, attachments) | **Cloudflare R2** | 10 GB |
| Email (invitations, reminders) | **Brevo** SMTP | 300 emails a day |

**Why some parts aren't on Vercel:**
- The worker never stops: it checks for work every 2 seconds. Vercel functions can't run like that, and the Hobby plan runs cron jobs only once a day.
- Keycloak and ClamAV are long-running servers too.

The API is never called from browsers: only the web service's server code calls it.

**Not public yet:**
- The payment webhook (`POST /billing/webhook`).
- The mobile app's API access.

Both need a public `/api` path. To add one, give the NestJS app the global prefix `api` and add `{ "source": "/api/(.*)", "destination": { "service": "api" } }` before the catch-all rewrite.

## 1. Database (Neon)
1. Create a Neon project with a database called `saqrih`.
2. In its SQL editor, run this, with three new passwords (`openssl rand -base64 24`):
   ```sql
   create role saqrih_owner login password '...';
   create role saqrih_app login password '...' nobypassrls;
   create role saqrih_worker login password '...' nobypassrls;
   grant saqrih_app to saqrih_worker;
   grant saqrih_owner to neondb_owner;  -- lets the console manage it
   alter database saqrih owner to saqrih_owner;
   alter schema public owner to saqrih_owner;
   revoke all on schema public from public;
   ```
3. Note the three connection strings. Use Neon's **direct** host, not the pooled one, and keep `?sslmode=require`.

## 2. The free server (worker, sign-in, scanning)
1. Create an Oracle Cloud **Always Free** Ampere A1 instance: Ubuntu 24.04, 2–4 OCPUs and 12–24 GB of memory. Open ports 80 and 443.
2. Point a DNS name at it for sign-in, for example `auth.example.com`. A domain you own works, or a free DuckDNS name.
3. On the server:
   ```sh
   sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 git
   git clone https://github.com/NaflanNadeer/saqrih-one.git && cd saqrih-one
   cp infra/free-server/.env.example infra/free-server/.env
   nano infra/free-server/.env      # every value; secrets: openssl rand -base64 32
   sudo docker compose -f infra/free-server/docker-compose.yml --env-file infra/free-server/.env up -d --build
   ```
   - `migrate` applies the database migrations to Neon. The worker starts once they're done.
   - Caddy fetches the HTTPS certificate.
   - Keycloak imports the `saqrih` realm the first time it starts.
4. Invite the first Saqrih administrator:
   ```sh
   sudo docker compose -f infra/free-server/docker-compose.yml --env-file infra/free-server/.env run --rm migrate \
     node scripts/bootstrap-platform.mjs you@example.com
   ```
   Then create the same email as a Keycloak user, following `infra/keycloak/README.md` ("Only the very first Saqrih staff member…").

   The Keycloak admin console isn't public. Reach it through a tunnel: `ssh -L 8080:127.0.0.1:8080 ubuntu@<server>`, then open http://localhost:8080/admin.

## 3. Vercel (web and API)
1. Vercel → **Add New → Project** → import `NaflanNadeer/saqrih-one`. Leave the root directory at the repository root: `vercel.json` defines both services.
2. Add environment variables. Don't set `API_URL`: Vercel injects it through the binding.

   | Name | Value |
   | --- | --- |
   | `ENABLE_EXPERIMENTAL_COREPACK` | `1` (uses the pnpm version pinned in `package.json`) |
   | `NODE_ENV` | `production` |
   | `DATABASE_APP_URL` | the Neon `saqrih_app` connection string |
   | `DOCUMENT_MASTER_KEY` | the **same** value as on the server |
   | `OIDC_ISSUER` | `https://auth.example.com/realms/saqrih` |
   | `OIDC_CLIENT_ID` | `saqrih-web` |
   | `OIDC_CLIENT_SECRET` | the same value as `OIDC_CLIENT_SECRET` on the server |
   | `OIDC_MFA_SETUP` | `kc_action=CONFIGURE_TOTP` |
   | `WEB_PUBLIC_URL` | the Vercel address, for example `https://saqrih-one.vercel.app` (the server's `WEB_URL` must match) |
   | `STORAGE_DRIVER`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | as on the server |
   | `SCANNER`=`clamav`, `CLAMAV_HOST`=`clamav`, `EMAIL_DRIVER`=`smtp`, `SMTP_HOST`, `SMTP_FROM` | The production checks need these. The API itself doesn't scan or send email: the worker does. |

   Don't set `WEB_DEV_AUTH`, `WEB_DEMO` or `DEV_AUTH_ENABLED`.
3. Deploy. Each push to `main` deploys again. Sign-in only works on the address in `WEB_PUBLIC_URL`.
4. Check: sign in at the Vercel address with the administrator from step 2.4.

## 4. Files and email
- **R2:**
  - Create a private bucket `saqrih-files`, and an API token with *Object Read & Write* on that bucket only.
  - Files are encrypted with `DOCUMENT_MASTER_KEY` before upload. **Keep a safe copy of that key**: without it, stored files can't be read.
- **Brevo:**
  - Verify a sender, create an SMTP key, and put it in `SMTP_USER` and `SMTP_PASSWORD` on the server.
  - Keycloak uses the same values for its own emails.

## 5. Before inviting real customers
- **Backups:** follow `docs/runbooks/backup-restore.md`. Neon's free tier keeps only a short restore history, so copy dumps off-site, for example to a second R2 bucket. Do the same for the Keycloak database on the server.
- **Updates:** for the server, run `git pull && sudo docker compose … up -d --build`. Migrations run before the worker restarts. Vercel redeploys on its own.
- **Payments:** none are taken automatically. Saqrih staff mark invoices as paid.
- **Limits:** the free tiers have no failover and no uptime promise. Upgrade before you depend on them.
