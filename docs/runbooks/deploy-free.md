# Deploying Saqrih One on free tiers: everything from one Vercel project

This is a **staging or pilot** setup, using free services only. Treat it as a trial run, not a production launch. Production WPS exports stay switched off.

| Part | Where | How |
| --- | --- | --- |
| Web app (`web`, public at `/`) | Vercel | `vercel.json` |
| API (`api`, internal) | Vercel, same project | The web service calls it through the `API_URL` binding. Its build creates the database roles and runs the migrations (`scripts/vercel-setup.mjs`). |
| Background jobs: emails, reminders, renewals | Vercel schedule, every 15 minutes | `/cron/worker` → `POST /internal/worker/run` |
| PostgreSQL | **Neon**, added inside Vercel (Storage) | free |
| Sign-in | **Auth0** | free plan |
| Email | **Brevo** SMTP, or any SMTP service | free, 300 a day |

**File uploads are off at first** (`STORAGE_DRIVER=none`). Attaching a scan returns "uploads are switched off". Everything else works: records, expiry dates, reminders, cases, leave, payroll, reports and tools. Uploads need a private bucket and a virus scanner (ClamAV). See "Later" at the end.

## 1. Database: Neon, inside Vercel
In the Vercel project: **Storage → Create Database → Neon → Free**, and connect it to the project. This sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`; you don't copy anything. On each production build, the API:
- creates two database roles with your passwords: `saqrih_app` for requests and `saqrih_worker` for background jobs. The app never uses Neon's owner role.
- applies pending migrations.

## 2. Sign-in: Auth0
1. Sign up at auth0.com (free). Create an application: **Applications → Create Application → Regular Web Application**.
2. In its **Settings**:
   - **Allowed Callback URLs**: `https://<your-project>.vercel.app/auth/oidc/callback`
   - **Allowed Logout URLs**: `https://<your-project>.vercel.app/sign-in`
   - Copy the **Domain**, **Client ID** and **Client Secret**.
3. **Authentication → Passwordless → Email**: turn it on, and enable it for this application. Under **Connections**, turn **off** "Username-Password-Authentication" for this application.

   Why: with passwords, a stranger could register an invited person's email address before they do. With an emailed code, only the person who reads that inbox can sign in.
4. **Security → Multi-factor Auth**: turn on **One-time Password**, and set the policy to **Always**. Admins of companies and agencies, and Saqrih staff, are refused without two-step verification. Saqrih One checks this through the `amr: ["mfa"]` claim Auth0 sends. To allow sign-in with the emailed code only, set `MFA_REQUIRED=off` in Vercel. That's the owner's choice; the default stays on.

Invitations from Saqrih One are emailed by the app itself, with a link to the sign-in page. The person signs in with the invited address, and Auth0 creates the account the first time.

## 3. Email: Brevo
Verify a sender address and create an **SMTP key**. You need the host (`smtp-relay.brevo.com`), the login and the key.

## 4. Vercel environment variables (Production)
Make every secret with `openssl rand -base64 32`, or a password generator: letters and digits, 32 or more characters.

| Name | Value |
| --- | --- |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` |
| `NODE_ENV` | `production` |
| `DB_APP_PASSWORD`, `DB_WORKER_PASSWORD` | two new secrets (letters, digits, `+/=_-`, 24+ characters) |
| `DOCUMENT_MASTER_KEY` | a new secret: **exactly** `openssl rand -base64 32`. Keep a copy somewhere safe |
| `CRON_SECRET` | a new secret: the schedule's key |
| `OIDC_ISSUER` | `https://<auth0 domain>/`, **with** the trailing slash |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | from Auth0 |
| `STORAGE_DRIVER` | `none` |
| `EMAIL_DRIVER` | `smtp` |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | from Brevo; `SMTP_FROM` like `Saqrih One <no-reply@your-domain>` |
| `SAQRIH_ADMIN_EMAIL` | your email: the first Saqrih administrator, invited on the first build |

**Don't set** any of these:
- `API_URL`, which comes from the binding
- `DATABASE_*`, which comes from Neon or is derived from it
- `WEB_PUBLIC_URL`, which defaults to the production domain; set it only for a custom domain
- `DEV_AUTH_ENABLED`, `WEB_DEV_AUTH` or `WEB_DEMO`

Then **Deployments → Redeploy**. If the build fails, its log says which setting is missing.

## 5. First sign-in
Open the production address → **Sign in** → enter `SAQRIH_ADMIN_EMAIL` → enter the code Auth0 emails you → set up the one-time password app. Then, from **Organisations**, create the first company and invite its admin.

## Later
- **File uploads:** set `STORAGE_DRIVER=s3` with a private Cloudflare R2 bucket (`S3_*`). Run ClamAV somewhere the worker can reach, with `SCANNER=clamav` and `CLAMAV_HOST`. The production checks refuse uploads without a real scanner. `infra/free-server/` has a ready kit (ClamAV, plus Keycloak and a worker that runs all the time) for one always-free Oracle Cloud server.
- **Backups:** Neon's free tier keeps only a short restore history. Copy dumps off-site (`docs/runbooks/backup-restore.md`).
- **Payments:** none are taken automatically; Saqrih staff mark invoices as paid. The payment webhook needs a public `/api` path, which isn't set up yet.
- **Limits:** the free tiers have no failover and no uptime promise. Upgrade before you depend on them.
