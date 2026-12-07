# Saqrih One

This is the platform for a Qatar workforce compliance and PRO-agency product. The current milestone is **M17.6: what's new**: Saqrih's newest published product update shows inside the app until dismissed. M17.5 added past employers: when someone leaves a company or ends their link, they keep their own copy of what it recorded (role, dates, documents, published payslips), visible only to them. M17.4 added content management: Saqrih staff write help articles, FAQs, guides and product updates with a second-person review before publishing and every version kept, shown at /help, /guides and /updates; staff are emailed about new website messages. M17.3 added agency white-label: an agency's name, colour and logo on its clients' case pages, its own workspace and case emails, always with Saqrih One named as the technology provider. M17.2 added referrals: a share link for every company, agency and personal space, attribution on sign-ups and enquiries, and a reward once a referred customer pays its first invoice, with self-referral refused. M17.1 added the public website: homepage, product, pricing (from billing's own prices), security, contact and demo requests for Saqrih staff, and draft terms and privacy pages, in English and Arabic. M16.3 added employer linking: a verified company gives an employee a one-time code, and the person sees who is asking and what is shared before linking their own account; either side can end it. M16.2 added a copy and deletion of a personal space's data. M16.1 added free personal and family accounts: anyone signs up with just an email, and keeps their own and their family's documents and reminders, private from employers. The web app and API also deploy as one Vercel project (`vercel.json`, `docs/runbooks/deploy-free.md`). M15.3 added the free WPS salary file checker. M15.2 added features by plan, staff feature switches, maintenance mode and agency plans. M15.1 added subscriptions and billing. M14.1 added the company dashboard and monthly reports. M12.5 added attendance and timesheets. M12.4 added company announcements. M12.3 added letters written from the employee record. The mobile app (M13.2) is on hold. M13.1 added the employee mobile app (`apps/mobile`, ADR-008). M12.2 added employee requests. M12.1 added leave management. M11.2 added salary import, monthly comparison and payslips (ADR-021). M11.1 added payroll and the WPS file, for testing only. M10.1 added real email, file storage and virus scanning (ADR-020, `infra/local-services`). M9.5 added creating customer organisations and ending access for leavers. M9.4 added removing access and changing roles. M9.3 made invitations create the sign-in account and email the link. M9.2 connected Keycloak (ADR-004, set-up in `infra/keycloak`). M9.1 added real sign-in through any OpenID Connect provider (ADR-019). M8 added **employee self-service** (workers see their own documents and expiry dates, get their own reminders, and report renewals that HR accepts or rejects; isolation enforced by RESTRICTIVE database policies; ADR-018). M7.3 released the minimum-wage check, so all nine free tools at `/tools` are live (owner-approved where they apply the law, not lawyer-reviewed). M6.2 added the one-command local demo (`pnpm demo`) and pilot polish. M6.1 added data entry, documents and attachments, the import wizard, calendar, members, CSP nonces and accessibility checks. M6 was the web client itself. It is a server-rendered Next.js app (`apps/web`) for companies, PRO agencies, client portals and Saqrih staff. It sits on the M1–M5 API: foundation, employees and import, documents and reminders, agency cases, and pilot hardening.

Plan: https://claude.ai/artifact/Hmr4TDoT1BhbsNzJmr2W6Y · Milestone reports: `docs/milestones/` · Decisions: `docs/adr/` · API contract: `docs/api/openapi.json`

## Requirements
- Node 22 and pnpm 10
- PostgreSQL 16 on 127.0.0.1:5432, with a superuser reachable as `DATABASE_ADMIN_URL` (default `postgres://postgres@127.0.0.1:5432/postgres`). It's used only to create the local databases and roles.

## Setup
```bash
pnpm install
pnpm build
node scripts/migrate.mjs --reset --seed   # creates saqrih_dev, roles saqrih_owner/saqrih_app, synthetic seed
pnpm test                                 # recreates saqrih_test and runs every suite
```
- The test suite always uses `saqrih_test`, even if you have sourced `.env`.
- `migrate.mjs` installs the built-in roles from `packages/types` after every run, in every environment, and repairs drift.
- Database roles: `saqrih_owner` runs migrations; `saqrih_app` serves the API; `saqrih_worker` runs the worker and is the only role that may claim work across tenants. Outside local development, ops must create `saqrih_worker` (LOGIN, NOBYPASSRLS, member of `saqrih_app`) before migration 0005.
- `migrate.mjs` refuses to run if `DB_NAME` and `DATABASE_OWNER_URL` name different databases.

## Run the API locally
```bash
cp .env.example .env    # dev values only
set -a; . ./.env; set +a
node apps/api/dist/main.js      # API on :3000
node apps/worker/dist/main.js   # worker (reminders, scans, email) in a second terminal; connects as saqrih_worker
curl localhost:3000/health
```
- **Development providers only.** Attachments are encrypted into `STORAGE_DIR`, the scanner detects only the EICAR test file, and email is captured, never sent. Config refuses all three when `NODE_ENV=production` (ADR-006).
- **Reminders** fire at 08:00 Qatar time on the planned days before expiry. Recipients are members with `document.write`.
Local tokens come from `POST /dev/token` with `{"userId": "...", "orgId": "...", "mfa": true}`. That endpoint exists only when `DEV_AUTH_ENABLED=true`, and the config refuses that setting in production.

## Run the demo (one command)
With PostgreSQL running (see Requirements):
```bash
pnpm install
pnpm demo            # builds, creates the saqrih_demo database on first run, starts API + worker + web
# open http://127.0.0.1:3001 and pick a persona from the suggested tour; Ctrl+C stops everything
pnpm demo --reset    # start again from fresh synthetic data
```
- **Synthetic data only, this computer only** (ADR-016). Everything listens on 127.0.0.1. Files are stored locally, the scanner is the development one, and emails are captured, never sent. Every page shows a demo banner.
- **Its own database and folders:** `saqrih_demo`, `.data/demo-storage`, `.data/demo-logs`. It never touches `saqrih_dev` or the test databases.
- **Ports 3000 and 3001 must be free.** Stop `pnpm dev` or a running API first.
- **"Qatar Bay Logistics (sample, new signup)"** is an empty company, there to show the getting-started checklist and the import wizard from scratch. `/imports` offers a template CSV.
- **Self-service:** two Al Nakheel employees (the "Employee (self-service)" personas) see only their own documents at `/my`, and can report a renewal. Sign in as the HR manager to accept it at `/renewals`.

## Free tools
Public calculators at `/tools`. No sign-in, nothing stored, no API calls (ADR-017).
- **Live, `general` (no legal claims):** service duration, daily and hourly wage, document renewal planner.
- **Live, `owner-approved`:** gratuity, final settlement, annual leave, overtime, notice period, minimum wage.
  - Checked on 2026-11-29 against the texts in `docs/sources/` (see its README) and approved by the owner. They are **not reviewed by a lawyer**, and each page says so.
  - Every assumption cites its article of the law.
- **Drafts:** none at present. A future draft rule stays off unless `FREE_TOOLS_DRAFTS=preview` (or `pnpm demo --draft-tools`), and then shows a "DRAFT, NOT LEGAL ADVICE" banner.
- **Rules and calculations** live in `packages/calculations` (`tools.ts` is the registry). Each result can be downloaded as a text summary.

## Run the web app locally (development)
```bash
node scripts/dev-personas.mjs .data/dev-personas.json      # synthetic sign-in personas
cd apps/web
API_URL=http://127.0.0.1:3000 WEB_DEV_AUTH=true DEV_PERSONAS_FILE=../../.data/dev-personas.json pnpm dev
# open http://localhost:3001 and pick a persona
```
- **Dev sign-in.** `WEB_DEV_AUTH` works with `pnpm dev`, or with a production build only in the local demo (`WEB_DEMO=local`, ADR-016). Otherwise a production build refuses to serve. Persona sign-in, and the API's `/dev/token`, answer only requests addressed to `localhost`, `127.0.0.1` or `[::1]`.
- **On Windows, delete `apps/web/.next` before running `pnpm build` after `pnpm dev`.** The dev server leaves a `.next/server/middleware` directory that the production build cannot replace (EPERM).
- **Server-side only.** Pages render on the server, changes are plain HTML forms, and the API token lives in an `httpOnly` cookie that browser JavaScript never sees (ADR-007).

## Endpoints
Every `/orgs/:orgId` route requires the token's selected workspace to be `orgId` and an active membership there. Other organisations' ids return 404. The full contract is at `GET /openapi.json`.

| Method | Path | Permission |
| --- | --- | --- |
| GET | /health, /openapi.json | public |
| GET | /me | any signed-in user |
| GET | /orgs/:orgId | org.read |
| GET / POST | /orgs/:orgId/members | member.read (audited) / member.invite (audited; no email sent) |
| GET / POST | /orgs/:orgId/branches, /departments | employee.read / structure.manage |
| GET / POST | /orgs/:orgId/employees | employee.read (audited) / employee.write |
| GET / PATCH | /orgs/:orgId/employees/:employeeId | employee.read (audited) / employee.write (needs `version`) |
| GET | /orgs/:orgId/exports/employees.csv | employee.export (audited; formula-safe) |
| POST / GET | /orgs/:orgId/employee-imports | employee.import (upload raw CSV/XLSX body / history) |
| POST | /orgs/:orgId/employee-imports/:id/preview, /commit, /rollback | employee.import |
| GET | /orgs/:orgId/self | self.read (employee_self only; own record and documents) |
| POST | /orgs/:orgId/self/documents/:documentId/renewals | self.renewal.submit (own documents only) |
| GET | /orgs/:orgId/renewal-submissions | document.write |
| POST | /orgs/:orgId/renewal-submissions/:id/accept, /reject | document.write (accept updates the document and re-plans reminders) |
| GET / POST | /orgs/:orgId/employees/:employeeId/self-service | employee.read / employee.write (invite the employee by email) |
| GET | /orgs/:orgId/employee-imports/:id, /errors.csv | employee.import |
| GET | /orgs/:orgId/document-types | document.read |
| GET / POST | /orgs/:orgId/documents | document.read (audited; numbers masked) / document.write (plans reminders) |
| GET / PATCH | /orgs/:orgId/documents/:id | document.read (audited) / document.write (`version`; re-plans reminders; `archived: true`) |
| GET | /orgs/:orgId/documents/:id/number | document.number.read (audited every time) |
| GET | /orgs/:orgId/documents/:id/reminders | document.read |
| GET / POST | /orgs/:orgId/documents/:id/attachments | document.read / document.write (raw PDF/JPEG/PNG body, ≤ 10 MB) |
| POST | /orgs/:orgId/documents/:id/attachments/:attId/download-link | document.file.read (5-minute link, audited) |
| GET | /files/:token | the same signed-in user the link was issued to |
| GET / POST | /orgs/:orgId/notifications, /:id/read | org.read (own notifications only) |
| GET / POST | /orgs/:orgId/delegations, /:id/revoke | delegation.manage (company admin; audited) |
| GET | /orgs/:agencyId/clients | client.read (active delegations only) |
| GET | /orgs/:agencyId/clients/:clientId/employees, /documents | client.read + scope employee.basic / documents or renewals (logged in the client's audit) |
| GET / POST | /orgs/:orgId/cases, /board, /:caseId | case.read / case.write (company: in-house; agency: for a delegated client) |
| PATCH / POST | /orgs/:orgId/cases/:caseId, /status, /checklist/:itemId | case.write (handler only) |
| POST | /orgs/:orgId/cases/:caseId/comments | case.write (internal notes stay with your organisation) |
| POST | /orgs/:orgId/cases/:caseId/quotes, /quotes/:quoteId/decision | case.write (agency) / case.approve (client) |
| GET / POST / PATCH | /orgs/:orgId/document-requirements | report.read / compliance.manage |
| GET | /orgs/:orgId/reports/expiring, /overdue, /missing (`?format=csv`) | report.read (audited; CSV formula-safe) |
| GET | /orgs/:orgId/calendar?from=&to= | document.read (case due dates with case.read) |
| GET / POST | /orgs/:platformId/platform/orgs, /orgs/:id/verify | platform.org.verify (Saqrih staff only) |
| GET / POST | /orgs/:platformId/support-access, /:id/end, /:id/employees, /:id/documents | support.request (read-only, approved grants only) |
| GET / POST | /orgs/:orgId/support-requests, /:id/approve, /deny, /revoke | support.approve (company admin; 60-minute grants) |

### Importing employees
1. **Upload.** `POST /orgs/:orgId/employee-imports` with the file as the raw body (`Content-Type: text/csv` or the xlsx type). The response suggests a column mapping. Limits: 5 MB, 10,000 rows.
2. **Preview.** `POST .../:id/preview` with `{"columns": {"staffNo": 0, "fullName": 1, ...}}` checks every row and writes nothing.
   - Existing staff numbers are skipped unless you send `"onExisting": "update"`.
   - Ambiguous dates (every day ≤ 12) need `"dateFormat": "DMY" | "MDY" | "YMD"`.
3. **Commit.** `POST .../:id/commit` with `{"confirm": true, "expected": {"create": n, "update": m}}` writes everything in one transaction. Rows with errors are skipped only when you add `"allowErrors": true`.
4. **Roll back.** `POST .../:id/rollback` with `{"confirm": true}` undoes the import. It is refused if any affected employee has been edited since.

## Backups
`PG_BIN=<postgres bin> node scripts/backup-drill.mjs` dumps, encrypts (`BACKUP_KEY`), restores into a scratch database and verifies it. See `docs/runbooks/backup-restore.md`. The test suite runs the drill when `pg_dump` is available (set `PG_BIN`), and always in CI.

## Layout
```
apps/api               NestJS API (guards: Auth → Tenant → Permission; OpenAPI generated from zod)
apps/web               Next.js web client (server-rendered, plain forms, EN + draft AR/RTL)
apps/worker            launches the worker (code in apps/api/src/worker: Postgres job queue, reminders, scans, email)
packages/types         permission keys, roles, shared types
packages/validation    zod request/response schemas (shared by API, import and OpenAPI)
packages/spreadsheet   dependency-free CSV/XLSX reader, date detection, formula-safe CSV export
packages/config        env validation (refuses dev auth in production)
packages/calculations  Qatar gratuity rule, DRAFT v0, not exposed
database/migrations    SQL migrations (RLS, audit chain, workforce records, documents and reminders)
scripts/               migrate + synthetic seed
docs/api/openapi.json  generated contract; a test fails if it is stale (pnpm --filter @saqrih/api openapi)
```

All seed data is synthetic. Never load real employee data into development or test databases.
