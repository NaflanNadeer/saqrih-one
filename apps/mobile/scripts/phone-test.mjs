#!/usr/bin/env node
// Runs the Android test version on a phone connected by USB, with made-up data and a real Keycloak sign-in.
// Everything stays on this computer; the phone reaches it through the cable (adb reverse), not the network.
//   ANDROID_HOME=<sdk> KEYCLOAK_HOME=<keycloak> KEYCLOAK_JAVA=<java 21> node scripts/phone-test.mjs
// PostgreSQL must be running and the project built. Ctrl+C stops it. Its database is recreated each time.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { ANDROID_HOME, KEYCLOAK_HOME, KEYCLOAK_JAVA } = process.env;
const apk = join(root, "apps", "mobile", "dist-android", "saqrih-one-test.apk");
if (!ANDROID_HOME || !KEYCLOAK_HOME || !KEYCLOAK_JAVA) throw new Error("ANDROID_HOME, KEYCLOAK_HOME and KEYCLOAK_JAVA are needed");
if (!existsSync(apk)) throw new Error(`${apk} is missing: run scripts/build-android.mjs first`);
const win = process.platform === "win32";
const [API, KC] = ["http://127.0.0.1:3000", "http://127.0.0.1:3183"];
const DB = "saqrih_phone";
const PASSWORD = "phone-test-123";
const dir = mkdtempSync(join(tmpdir(), "saqrih-phone-"));
const secret = () => randomBytes(24).toString("hex");
const adminPassword = secret();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const running = [];
function start(name, file, args, env) {
  const p = spawn(file, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const log = createWriteStream(join(dir, `${name}.log`));
  p.stdout.pipe(log);
  p.stderr.pipe(log);
  running.push(p);
}
function stop(code = 0) {
  for (const p of running) if (win) spawnSync("taskkill", ["/PID", String(p.pid), "/T", "/F"]);
  else p.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop());
async function ready(url, seconds) {
  for (let i = 0; i < seconds; i += 1, await wait(1000)) if (await fetch(url).then((r) => r.ok, () => false)) return;
  throw new Error(`${url} did not start. Logs: ${dir}`);
}

try {
  for (const url of [`${API}/health`, KC]) if (await fetch(url).then(() => true, () => false)) throw new Error(`${url} is already in use: stop the demo or an earlier test first`);
  console.log("Starting (the first minute or two is Keycloak)...");
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed", "--demo"], { env: { ...process.env, DB_NAME: DB, NODE_ENV: "test", DATABASE_OWNER_URL: undefined }, encoding: "utf8" });
  if (mig.status !== 0) throw new Error(mig.stderr);
  mkdirSync(join(KEYCLOAK_HOME, "data", "import"), { recursive: true });
  copyFileSync(join(root, "infra", "keycloak", "realm-saqrih.json"), join(KEYCLOAK_HOME, "data", "import", "realm-saqrih.json"));
  const kc = [join(KEYCLOAK_HOME, "bin", win ? "kc.bat" : "kc.sh"), "start-dev", "--import-realm", "--db=dev-mem", "--http-host=127.0.0.1", "--http-port=3183"];
  start("keycloak", win ? "cmd.exe" : "sh", [...(win ? ["/c"] : []), ...kc], {
    JAVA_HOME: KEYCLOAK_JAVA, KC_BOOTSTRAP_ADMIN_USERNAME: "admin", KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    SAQRIH_CLIENT_SECRET: secret(), SAQRIH_INVITE_SECRET: secret(), SAQRIH_WEB_URL: "http://127.0.0.1:3001",
    SAQRIH_SMTP_HOST: "127.0.0.1", SAQRIH_SMTP_PORT: "1", SAQRIH_SMTP_FROM: "no-reply@sample.test",
  });
  const env = {
    NODE_ENV: "test", PORT: "3000", LOG_LEVEL: "info", DEV_AUTH_ENABLED: "false",
    OIDC_ISSUER: `${KC}/realms/saqrih`, OIDC_CLIENT_ID: "saqrih-web", OIDC_MOBILE_CLIENT_ID: "saqrih-mobile",
    DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
    DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
    DOCUMENT_MASTER_KEY: randomBytes(32).toString("base64"), STORAGE_DIR: join(dir, "files"),
  };
  for (const name of ["api", "worker"]) start(name, process.execPath, [join(root, "apps", name, "dist", "main.js")], env);
  await ready(`${API}/health`, 60);
  await ready(`${KC}/realms/saqrih`, 240);

  // The made-up employee's account.
  const s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed({ demo: true });
  const person = s.users.find((u) => u.roleKey === "employee_self");
  const signIn = await fetch(`${KC}/realms/master/protocol/openid-connect/token`, { method: "POST", body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: adminPassword }) });
  const made = await fetch(`${KC}/admin/realms/saqrih/users`, {
    method: "POST",
    headers: { authorization: `Bearer ${(await signIn.json()).access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ username: person.email, email: person.email, emailVerified: true, enabled: true, firstName: "Sample", lastName: "Person", credentials: [{ type: "password", value: PASSWORD, temporary: false }] }),
  });
  if (!made.ok) throw new Error(`could not create the sample account: ${made.status} ${await made.text()}`);
  console.log(`\nReady on this computer. Sign in on the phone with:\n\n    Email     ${person.email}\n    Password  ${PASSWORD}\n`);

  const adb = (...args) => spawnSync(join(ANDROID_HOME, "platform-tools", win ? "adb.exe" : "adb"), args, { encoding: "utf8" });
  let said = "";
  for (;;) {
    const state = /\t(device|unauthorized)/.exec(adb("devices").stdout)?.[1];
    if (state === "device") break;
    const say = state ? "Unlock the phone and accept \"Allow USB debugging\"." : "Connect an Android phone by USB, with USB debugging turned on (see apps/mobile/README.md).";
    if (say !== said) console.log((said = say));
    await wait(2000);
  }
  for (const port of ["3000", "3183"]) {
    const r = adb("reverse", `tcp:${port}`, `tcp:${port}`);
    if (r.status !== 0) throw new Error(r.stderr);
  }
  console.log("Installing on the phone...");
  const r = adb("install", "-r", apk);
  if (r.status !== 0) throw new Error(`${r.stdout}${r.stderr}`);
  adb("shell", "monkey", "-p", "com.saqrih.one.test", "-c", "android.intent.category.LAUNCHER", "1");
  console.log("Saqrih One Test is open on the phone. Keep the cable connected. Press Ctrl+C here to stop.");
} catch (e) {
  console.error(String(e.message ?? e));
  stop(1);
}
