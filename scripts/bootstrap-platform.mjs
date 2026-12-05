#!/usr/bin/env node
// First start on a new server: creates the Saqrih platform organisation (once) and invites its first
// administrator. That person then signs in through the identity provider with this email address.
//
//   DATABASE_OWNER_URL=... node scripts/bootstrap-platform.mjs admin@example.com
import { randomUUID } from "node:crypto";
import pg from "pg";

const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("usage: node scripts/bootstrap-platform.mjs <admin email>");
if (!process.env.DATABASE_OWNER_URL) throw new Error("DATABASE_OWNER_URL is required");

const c = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
await c.connect();
try {
  await c.query("begin");
  let org = (await c.query("select id from organisation where kind = 'platform'")).rows[0]?.id;
  if (!org) {
    org = randomUUID();
    await c.query("insert into organisation (id, kind, legal_name) values ($1, 'platform', 'Saqrih platform')", [org]);
  }
  const has = await c.query("select 1 from membership where org_id = $1 and (invited_email = $2 or user_id in (select id from app_user where email = $2))", [org, email]);
  if (!has.rowCount) {
    await c.query(
      "insert into membership (id, org_id, role_id, status, invited_email, mfa_required) values ($1, $2, (select id from role where org_id is null and key = 'platform_admin'), 'invited', $3, true)",
      [randomUUID(), org, email],
    );
  }
  await c.query("commit");
  console.log(`bootstrap: ${email} is invited as platform administrator; sign in with that address`);
} catch (e) {
  await c.query("rollback");
  throw e;
} finally {
  await c.end();
}
