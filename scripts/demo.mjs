#!/usr/bin/env node
// Local demo (ADR-016): one command that runs the whole product on this computer with synthetic data.
//
//   pnpm demo              build if needed, create the demo database on first run, start everything
//   pnpm demo --reset      start again from fresh synthetic data
//   pnpm demo --no-build   skip the build (use what is already built)
//   pnpm demo --draft-tools  also show calculators whose rules are still DRAFTS (none at present) under a
//                          "not legal advice" banner; drafts are off by default until checked against the law
//
// It uses its own database (saqrih_demo) and storage folder, so it never touches saqrih_dev or the test
// databases. Everything listens on 127.0.0.1 only. Development providers only: files are stored
// locally, the scanner is the development one, and emails are captured, never sent. Ctrl+C stops it.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const DB = "saqrih_demo";
const API_PORT = 3000;
const WEB_PORT = 3001;
const MOBILE_PORT = 3002;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const data = join(root, ".data");
const logs = join(data, "demo-logs");

const say = (m) => console.log(`[demo] ${m}`);
const fail = (m) => {
  console.error(`[demo] ${m}`);
  process.exit(1);
};

// ---- environment: the development values from .env.example, pointed at the demo database --------
const env = { ...process.env };
for (const line of readFileSync(join(root, ".env.example"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
for (const k of ["DATABASE_OWNER_URL", "DATABASE_APP_URL", "DATABASE_WORKER_URL"]) env[k] = env[k].replace(/\/[^/]+$/, `/${DB}`);
Object.assign(env, { NODE_ENV: "development", PORT: String(API_PORT), DB_NAME: DB, STORAGE_DIR: join(data, "demo-storage") });
const ADMIN_URL = env.DATABASE_ADMIN_URL ?? "postgres://postgres@127.0.0.1:5432/postgres";

// ---- checks -----------------------------------------------------------------------------------------
async function portFree(port) {
  return new Promise((resolve) => {
    const s = createServer().once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}
for (const p of [API_PORT, WEB_PORT, MOBILE_PORT]) {
  if (!(await portFree(p))) fail(`port ${p} is in use (an API, \`pnpm dev\` or an earlier demo?). Stop it, then run the demo again.`);
}

let dbExists = false;
try {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  dbExists = (await c.query("select 1 from pg_database where datname = $1", [DB])).rowCount === 1;
  await c.end();
} catch (e) {
  fail(
    `cannot reach PostgreSQL at ${ADMIN_URL.replace(/\/\/[^@]*@/, "//")} (${e.code ?? e.message}).\n` +
      "       Start it first; see README (Requirements). With the portable install:\n" +
      '       pg_ctl -D <data dir> -l <log file> -o "-c listen_addresses=127.0.0.1 -p 5432" start',
  );
}

// ---- build ------------------------------------------------------------------------------------------
function pnpm(argv) {
  // Under `pnpm demo`, npm_execpath is pnpm's own entry point: run it with this Node, no shell needed.
  const exec = process.env.npm_execpath;
  const r = exec && /pnpm/i.test(exec)
    ? spawnSync(process.execPath, [exec, ...argv], { cwd: root, stdio: "inherit", env: process.env })
    : spawnSync("pnpm", argv, { cwd: root, stdio: "inherit", env: process.env, shell: process.platform === "win32" });
  return r.status === 0;
}
if (!args.has("--no-build")) {
  // A folder left by `next dev` (no BUILD_ID) can block `next build` on Windows; it is only build output.
  const nextDir = join(root, "apps", "web", ".next");
  if (existsSync(nextDir) && !existsSync(join(nextDir, "BUILD_ID"))) rmSync(nextDir, { recursive: true, force: true });
  say("building (fast when nothing changed)...");
  if (!pnpm(["build"])) fail("the build failed; see the output above.");
}
for (const f of ["apps/api/dist/main.js", "apps/worker/dist/main.js", "apps/web/.next/BUILD_ID", "apps/mobile/dist/index.html"]) {
  if (!existsSync(join(root, f))) fail(`${f} is missing: run without --no-build.`);
}

// ---- database ---------------------------------------------------------------------------------------
const node = (script, argv) => spawnSync(process.execPath, [join(root, script), ...argv], { cwd: root, env, stdio: "inherit" }).status === 0;
if (args.has("--reset") || !dbExists) {
  say(dbExists ? "resetting the demo database..." : "creating the demo database (first run)...");
  rmSync(env.STORAGE_DIR, { recursive: true, force: true });
  if (!node("scripts/migrate.mjs", ["--reset", "--seed", "--demo"])) fail("could not create the demo database.");
} else if (!node("scripts/migrate.mjs", [])) fail("could not update the demo database.");
const personas = join(data, "demo-personas.json");
if (!node("scripts/dev-personas.mjs", [personas, "--demo"])) fail("could not write the demo personas.");

// ---- run --------------------------------------------------------------------------------------------
mkdirSync(logs, { recursive: true });
const children = [];
let stopping = false;
function start(name, argv, opts) {
  const log = createWriteStream(join(logs, `${name}.log`), { flags: "w" });
  const child = spawn(process.execPath, argv, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`[demo] ${name} stopped unexpectedly (exit ${code}). Its log: ${join(logs, `${name}.log`)}`);
    stop(1);
  });
  children.push(child);
}
function stop(code = 0) {
  stopping = true;
  for (const c of children) c.kill();
  process.exit(code);
}
process.on("SIGINT", () => {
  say("stopping...");
  stop(0);
});

start("api", [join(root, "apps/api/dist/main.js")], { cwd: root, env });
start("worker", [join(root, "apps/worker/dist/main.js")], { cwd: root, env });
const webEnv = { ...process.env, API_URL, WEB_DEV_AUTH: "true", WEB_DEMO: "local", DEV_PERSONAS_FILE: personas, NEXT_TELEMETRY_DISABLED: "1", FREE_TOOLS_DRAFTS: args.has("--draft-tools") ? "preview" : "" };
delete webEnv.NODE_ENV; // `next start` runs the production build
start("web", [join(root, "apps/web/node_modules/next/dist/bin/next"), "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], { cwd: join(root, "apps/web"), env: webEnv });
start("mobile", [join(root, "apps/mobile/scripts/preview.mjs"), String(MOBILE_PORT)], { cwd: root, env: { ...process.env, API_URL, DEV_PERSONAS_FILE: personas } });

async function ready(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
if (!(await ready(`${API_URL}/health`)) || !(await ready(`${WEB_URL}/sign-in`))) {
  console.error(`[demo] did not start within a minute. Logs: ${logs}`);
  stop(1);
}
console.log(`
  Saqrih One demo is running (synthetic data, this computer only).

    Open  ${WEB_URL}   and choose a persona from the suggested tour.
    Employee mobile app, in the browser: http://127.0.0.1:${MOBILE_PORT}
    Free tools (no sign-in): ${WEB_URL}/tools${args.has("--draft-tools") ? "  (draft calculators shown, marked as drafts)" : "  (all nine tools are released)"}

  Logs: ${logs}
  Press Ctrl+C to stop. Your demo data is kept; \`pnpm demo --reset\` starts fresh.
`);
