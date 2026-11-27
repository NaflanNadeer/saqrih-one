#!/usr/bin/env node
// Encrypted backup and restore drill (plan threat T14: "encrypted backups, quarterly restore drill").
//
//   node scripts/backup-drill.mjs                 back up DB_NAME, restore it into a scratch database,
//                                                 verify, drop the scratch database, keep the backup file
//   node scripts/backup-drill.mjs --restore FILE  restore and verify an existing encrypted backup
//
// Needs: BACKUP_KEY (32 bytes, base64), DATABASE_ADMIN_URL (to create/drop the scratch database),
// pg_dump/pg_restore on PATH or in PG_BIN. The backup is encrypted with AES-256-GCM before it touches
// disk; a tampered file, or one encrypted with another key, fails to decrypt and is never restored.
// Prints one JSON report and exits non-zero if anything does not verify.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = (k, d) => process.env[k] ?? d;
const args = process.argv.slice(2);

const DB = env("DB_NAME", "saqrih_dev");
if (!/^[a-z_][a-z0-9_]*$/.test(DB)) throw new Error("DB_NAME must be a simple identifier");
const ADMIN_URL = env("DATABASE_ADMIN_URL", "postgres://postgres@127.0.0.1:5432/postgres");
const OWNER_PW = env("DB_OWNER_PASSWORD", "dev-owner-pw");
const dbUrl = (name, user = "saqrih_owner", pw = OWNER_PW) => {
  const u = new URL(ADMIN_URL);
  u.username = user;
  u.password = pw;
  u.pathname = `/${name}`;
  return u.toString();
};
const KEY = Buffer.from(env("BACKUP_KEY", ""), "base64");
if (KEY.length !== 32) throw new Error("BACKUP_KEY must be 32 bytes, base64-encoded");
const BACKUP_DIR = resolve(env("BACKUP_DIR", join(root, ".data", "backups")));
const MAGIC = Buffer.from("SQB1");

function tool(name) {
  const dir = env("PG_BIN", "");
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const candidate = dir ? join(dir, exe) : exe;
  const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
  if (probe.status !== 0) throw new Error(`${name} not found; put it on PATH or set PG_BIN`);
  return candidate;
}

function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  c.setAAD(MAGIC);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}

function decrypt(blob) {
  if (blob.length < 32 || !blob.subarray(0, 4).equals(MAGIC)) throw new Error("not a Saqrih backup file");
  const d = createDecipheriv("aes-256-gcm", KEY, blob.subarray(4, 16));
  d.setAAD(MAGIC);
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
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

/** Row counts of every table, migration history, and the audit chain check. */
async function fingerprint(name) {
  return withClient(dbUrl(name), async (c) => {
    const tables = (await c.query("select tablename from pg_tables where schemaname = 'public' order by tablename")).rows.map((r) => r.tablename);
    const counts = {};
    for (const t of tables) counts[t] = (await c.query(`select count(*)::int as n from "${t}"`)).rows[0].n;
    const migrations = (await c.query("select name from schema_migrations order by name")).rows.map((r) => r.name);
    const broken = (await c.query("select audit_verify_chain() as b")).rows[0].b;
    return { counts, migrations, auditChainOk: broken === null };
  });
}

async function restoreAndVerify(file, report) {
  const blob = readFileSync(file);
  report.file = file;
  report.bytes = blob.length;
  let dump;
  try {
    dump = decrypt(blob);
  } catch {
    report.ok = false;
    report.error = "decrypt_failed";
    return report;
  }
  const scratch = `${DB}_restore_${Date.now()}`;
  const t0 = Date.now();
  await withClient(ADMIN_URL, (c) => c.query(`create database ${scratch} owner saqrih_owner`));
  try {
    await withClient(ADMIN_URL.replace(/\/[^/]*$/, `/${scratch}`), async (c) => {
      await c.query("revoke all on schema public from public");
      await c.query("alter schema public owner to saqrih_owner");
    });
    const r = spawnSync(tool("pg_restore"), ["--exit-on-error", "--no-owner", "--role=saqrih_owner", "-d", dbUrl(scratch)], { input: dump, encoding: "utf8", maxBuffer: 1 << 30 });
    if (r.status !== 0) {
      report.ok = false;
      report.error = "pg_restore_failed";
      report.detail = (r.stderr || "").split("\n").slice(0, 5).join(" ");
      return report;
    }
    report.restoreMs = Date.now() - t0;
    const [src, dst] = [await fingerprint(DB), await fingerprint(scratch)];
    report.tables = Object.keys(src.counts).length;
    report.rows = Object.values(dst.counts).reduce((a, b) => a + b, 0);
    report.mismatches = Object.keys({ ...src.counts, ...dst.counts }).filter((t) => src.counts[t] !== dst.counts[t]);
    report.migrationsMatch = JSON.stringify(src.migrations) === JSON.stringify(dst.migrations);
    report.auditChainOk = dst.auditChainOk;
    report.ok = report.mismatches.length === 0 && report.migrationsMatch && report.auditChainOk;
    return report;
  } finally {
    await withClient(ADMIN_URL, (c) => c.query(`drop database if exists ${scratch} with (force)`));
  }
}

const report = { db: DB, startedAt: new Date().toISOString() };
try {
  if (args[0] === "--restore") {
    if (!args[1] || !existsSync(args[1])) throw new Error("--restore needs an existing file");
    await restoreAndVerify(resolve(args[1]), report);
  } else {
    const t0 = Date.now();
    const d = spawnSync(tool("pg_dump"), ["-Fc", "-d", dbUrl(DB)], { maxBuffer: 1 << 30 });
    if (d.status !== 0) throw new Error(`pg_dump failed: ${(d.stderr || "").toString().split("\n")[0]}`);
    report.dumpMs = Date.now() - t0;
    mkdirSync(BACKUP_DIR, { recursive: true });
    const file = join(BACKUP_DIR, `${DB}-${new Date().toISOString().replace(/[:.]/g, "-")}.dump.enc`);
    const enc = encrypt(d.stdout);
    writeFileSync(file, enc, { mode: 0o600 });
    writeFileSync(`${file}.sha256`, `${createHash("sha256").update(enc).digest("hex")}\n`, { mode: 0o600 });
    report.plaintextInFile = enc.includes(Buffer.from("PGDMP")); // pg_dump's custom-format magic
    await restoreAndVerify(file, report);
    if (report.plaintextInFile) report.ok = false;
  }
} catch (e) {
  report.ok = false;
  report.error = e.message;
}
report.finishedAt = new Date().toISOString();
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exit(report.ok ? 0 : 1);
