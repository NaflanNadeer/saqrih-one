#!/usr/bin/env node
// Runs at the end of the API's Vercel build (vercel.json), production deployments only:
//   1. creates or updates the app and worker database roles on Neon (ADR-005: the API never connects as the owner),
//   2. applies pending migrations as Neon's owner role,
//   3. invites the first Saqrih administrator when SAQRIH_ADMIN_EMAIL is set (idempotent).
// Needs DATABASE_URL_UNPOOLED (or DATABASE_URL) from the Neon integration, DB_APP_PASSWORD and DB_WORKER_PASSWORD.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "production") {
  console.log("vercel-setup: not a Vercel production build, nothing to do");
  process.exit(0);
}
const ownerUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
const fail = (m) => {
  console.error(`vercel-setup: ${m}`);
  process.exit(1);
};
if (!ownerUrl) fail("no database: add Neon to the project (Storage → Neon), which sets DATABASE_URL");
for (const k of ["DB_APP_PASSWORD", "DB_WORKER_PASSWORD"]) {
  if (!/^[A-Za-z0-9+/=_-]{24,}$/.test(process.env[k] ?? "")) fail(`${k} must be set: at least 24 characters (openssl rand -base64 24)`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const c = new pg.Client({ connectionString: ownerUrl });
await c.connect();
try {
  for (const [role, pw] of [["saqrih_app", process.env.DB_APP_PASSWORD], ["saqrih_worker", process.env.DB_WORKER_PASSWORD]]) {
    const exists = (await c.query("select 1 from pg_roles where rolname = $1", [role])).rowCount;
    // Passwords are checked against a plain character set above, so they can be quoted safely here.
    await c.query(`${exists ? "alter" : "create"} role ${role} login password '${pw}' nobypassrls`);
  }
  await c.query("grant saqrih_app to saqrih_worker");
  console.log("vercel-setup: database roles ready");
} finally {
  await c.end();
}

const run = (script, args = []) => {
  const r = spawnSync(process.execPath, [join(root, "scripts", script), ...args], {
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production", DATABASE_OWNER_URL: ownerUrl },
  });
  if (r.status !== 0) fail(`${script} failed`);
};
run("migrate.mjs");
if (process.env.SAQRIH_ADMIN_EMAIL) run("bootstrap-platform.mjs", [process.env.SAQRIH_ADMIN_EMAIL]);
