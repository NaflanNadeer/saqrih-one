#!/usr/bin/env node
// Applies SQL migrations as the owner role; optionally resets the local database and seeds synthetic data.
// Local/dev/test only. Production migrations run from CI with the owner credential from the secret store.
//
//   node scripts/migrate.mjs                 apply pending migrations
//   node scripts/migrate.mjs --reset --seed  drop + recreate DB and roles (needs DATABASE_ADMIN_URL), then seed
//   ... --seed --demo                        also add the empty "new signup" company used by the local demo
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import pg from "pg";
import { buildSeed } from "./seed-data.mjs";

const { BUILT_IN_ROLES } = createRequire(import.meta.url)("../packages/types/dist/index.js");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const env = (k, d) => process.env[k] ?? d;

const ADMIN_URL = env("DATABASE_ADMIN_URL", "postgres://postgres@127.0.0.1:5432/postgres");
const OWNER_PW = env("DB_OWNER_PASSWORD", "dev-owner-pw");
const APP_PW = env("DB_APP_PASSWORD", "dev-app-pw");
const WORKER_PW = env("DB_WORKER_PASSWORD", "dev-worker-pw");

// One target database for every step. DB_NAME and DATABASE_OWNER_URL may both be set (for example
// after sourcing .env and then running the test suite with DB_NAME=saqrih_test); if they disagree we
// refuse, so a run can never reset one database and then migrate or seed another.
const dbFromUrl = (url) => (url ? decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null : null);
const urlDb = dbFromUrl(process.env.DATABASE_OWNER_URL);
const DB = process.env.DB_NAME ?? urlDb ?? "saqrih_dev";
if (urlDb && urlDb !== DB) {
  throw new Error(
    `DB_NAME (${DB}) and DATABASE_OWNER_URL (database ${urlDb}) point at different databases; unset one of them`,
  );
}
const ownerUrl = env("DATABASE_OWNER_URL", `postgres://saqrih_owner:${OWNER_PW}@127.0.0.1:5432/${DB}`);

if (!/^[a-z_][a-z0-9_]*$/.test(DB)) throw new Error("DB_NAME must be a simple identifier");
if (args.has("--reset") && env("NODE_ENV", "development") === "production") {
  throw new Error("--reset is refused when NODE_ENV=production");
}

async function withClient(url, fn) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function reset() {
  await withClient(ADMIN_URL, async (c) => {
    await c.query(`drop database if exists ${DB} with (force)`);
    for (const [role, pw, extra] of [
      ["saqrih_owner", OWNER_PW, ""],
      ["saqrih_app", APP_PW, " nobypassrls"],
      // The worker: everything the app role may do, plus the cross-tenant claim functions (ADR-005).
      ["saqrih_worker", WORKER_PW, " nobypassrls"],
    ]) {
      const exists = await c.query("select 1 from pg_roles where rolname = $1", [role]);
      const verb = exists.rowCount ? "alter" : "create";
      await c.query(`${verb} role ${role} login password '${pw.replace(/'/g, "''")}'${extra}`);
    }
    await c.query("grant saqrih_app to saqrih_worker");
    await c.query(`create database ${DB} owner saqrih_owner`);
  });
  await withClient(ADMIN_URL.replace(/\/[^/]*$/, `/${DB}`), async (c) => {
    await c.query("revoke all on schema public from public");
    await c.query("alter schema public owner to saqrih_owner");
  });
  console.log(`reset: database ${DB} recreated`);
}

async function migrate() {
  const dir = join(root, "database", "migrations");
  const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  await withClient(ownerUrl, async (c) => {
    await c.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set((await c.query("select name from schema_migrations")).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await c.query("begin");
      try {
        await c.query(readFileSync(join(dir, f), "utf8"));
        await c.query("insert into schema_migrations(name) values ($1)", [f]);
        await c.query("commit");
        console.log(`migrate: applied ${f}`);
      } catch (e) {
        await c.query("rollback");
        throw new Error(`migration ${f} failed: ${e.message}`);
      }
    }
  });
}

/**
 * Installs the built-in roles and their permissions exactly as packages/types defines them. Runs after
 * every migration in every environment (built-in roles are reference data, not seed data), so the
 * database can never drift from the code: missing permissions are added, removed ones are deleted.
 * Role ids are derived from the role key, so they are stable everywhere.
 */
export const builtInRoleId = (key) => {
  const h = createHash("sha256").update(`saqrih:builtin-role:${key}`).digest("hex");
  return `00000001-0000-7000-8000-${h.slice(0, 12)}`;
};

async function syncBuiltInRoles() {
  await withClient(ownerUrl, async (c) => {
    await c.query("begin");
    for (const [key, permissions] of Object.entries(BUILT_IN_ROLES)) {
      const name = key.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());
      const r = await c.query(
        `insert into role (id, org_id, key, name, built_in) values ($1, null, $2, $3, true)
         on conflict (key) where org_id is null do update set name = excluded.name returning id`,
        [builtInRoleId(key), key, name],
      );
      const id = r.rows[0].id;
      await c.query("delete from role_permission where role_id = $1 and not (permission = any($2))", [id, permissions]);
      await c.query("insert into role_permission (role_id, permission) select $1, unnest($2::text[]) on conflict do nothing", [id, permissions]);
    }
    await c.query("commit");
  });
  console.log(`roles: ${Object.keys(BUILT_IN_ROLES).length} built-in roles in sync`);
}

async function seed() {
  const s = buildSeed({ demo: args.has("--demo") });
  await withClient(ownerUrl, async (c) => {
    await c.query("begin");
    for (const o of s.orgs)
      await c.query("insert into organisation(id, kind, legal_name, cr_no, verified_at) values ($1,$2,$3,$4,now())", [
        o.id, o.kind, o.name, o.cr,
      ]);
    for (const u of s.users)
      await c.query("insert into app_user(id, email, display_name) values ($1,$2,$3)", [u.id, u.email, u.name]);
    for (const m of s.memberships)
      await c.query(
        "insert into membership(id, org_id, user_id, role_id, status, mfa_required) values ($1,$2,$3,(select id from role where org_id is null and key = $4),$5,$6)",
        [m.id, m.orgId, m.userId, m.roleKey, m.status, m.mfa],
      );
    for (const d of s.delegations)
      await c.query(
        "insert into delegation(id, agency_org_id, client_org_id, scopes, granted_by, revoked_at) values ($1,$2,$3,$4,$5,$6)",
        [d.id, d.agencyId, d.clientId, d.scopes, d.grantedBy, d.revokedAt],
      );
    for (const b of s.branches) await c.query("insert into branch(id, org_id, name) values ($1,$2,$3)", [b.id, b.orgId, b.name]);
    for (const d of s.departments) await c.query("insert into department(id, org_id, name) values ($1,$2,$3)", [d.id, d.orgId, d.name]);
    for (const e of s.employees)
      await c.query(
        `insert into employee(id, org_id, staff_no, full_name, nationality, job_title, branch_id, department_id,
                              joined_on, left_on, status, work_email)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [e.id, e.orgId, e.staffNo, e.fullName, e.nationality, e.jobTitle, e.branchId, e.departmentId, e.joinedOn, e.leftOn, e.status, e.workEmail],
      );
    for (const l of s.selfLinks) await c.query("update employee set user_id = $2 where id = $1", [l.employeeId, l.userId]);
    for (const d of s.documents) {
      await c.query(
        "insert into document(id, org_id, type_id, employee_id, expires_on) values ($1,$2,$3,$4, (now() at time zone 'Asia/Qatar')::date + $5::int)",
        [d.id, d.orgId, d.typeId, d.employeeId, d.expiresInDays],
      );
      await c.query("select app_plan_reminders($1, (now() at time zone 'Asia/Qatar')::date)", [d.id]);
    }
    await c.query("commit");
  });
  console.log(
    `seed: ${s.orgs.length} orgs, ${s.users.length} users, ${s.memberships.length} memberships, ` +
      `${s.employees.length} employees, ${s.documents.length} documents (synthetic)`,
  );
}

if (args.has("--reset")) await reset();
await migrate();
await syncBuiltInRoles();
if (args.has("--seed")) await seed();
