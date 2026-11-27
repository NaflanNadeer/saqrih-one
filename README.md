# Saqrih One

This is the platform for a Qatar workforce compliance and PRO-agency product. The current milestone is **M6: web client**. It is a server-rendered Next.js app (`apps/web`) for companies, PRO agencies, client portals and Saqrih staff. It sits on the M1–M5 API: foundation, employees and import, documents and reminders, agency cases, and pilot hardening.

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

## Run the web app locally
```bash
node scripts/dev-personas.mjs .data/dev-personas.json      # synthetic sign-in personas
cd apps/web
API_URL=http://127.0.0.1:3000 WEB_DEV_AUTH=true DEV_PERSONAS_FILE=../../.data/dev-personas.json pnpm dev
# open http://localhost:3001 and pick a persona
```
- **Dev sign-in.** `WEB_DEV_AUTH` works only with `pnpm dev` (NODE_ENV=development). A production build refuses to start with it.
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
