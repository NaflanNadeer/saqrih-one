// M9.2: the whole sign-in against a real Keycloak with the realm in infra/keycloak.
// Runs only when KEYCLOAK_HOME (an unpacked Keycloak) and JAVA_HOME are set. Uses an in-memory database.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, createWriteStream, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const home = process.env.KEYCLOAK_HOME;
const skip = home && process.env.JAVA_HOME ? false : "KEYCLOAK_HOME or JAVA_HOME not set";
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const [API, WEB, KC] = [3181, 3182, 3183].map((p) => `http://127.0.0.1:${p}`);
const DB = "saqrih_webtest7";
const PW = "correct-horse-battery-9";
const pg = createRequire(join(root, "package.json"))("pg");
const win = process.platform === "win32";
const procs = [];
const mails = [];
let smtp, s, adminToken, adminBrowser;

async function waitFor(url, seconds) {
  for (let i = 0; i < seconds * 2; i += 1) {
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 400) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

/** Just enough SMTP to receive Keycloak's emails. */
function mailbox() {
  return createServer((c) => {
    let buf = "";
    let body = null;
    c.write("220 test\r\n");
    c.on("error", () => undefined);
    c.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\r\n")) >= 0; ) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (body !== null) {
          if (line === ".") {
            mails.push(body.replace(/=\r\n/g, "").replace(/=3D/g, "="));
            body = null;
            c.write("250 ok\r\n");
          } else body += `${line}\r\n`;
        } else if (line === "DATA") {
          body = "";
          c.write("354 go\r\n");
        } else if (line === "QUIT") c.end("221 bye\r\n");
        else c.write("250 ok\r\n");
      }
    });
  });
}

const admin = (path, method = "GET", body) =>
  fetch(`${KC}/admin/realms/saqrih${path}`, { method, headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });

before(async () => {
  if (skip) return;
  smtp = mailbox();
  await new Promise((r) => smtp.listen(3184, "127.0.0.1", r));
  mkdirSync(join(home, "data", "import"), { recursive: true });
  copyFileSync(join(root, "infra", "keycloak", "realm-saqrih.json"), join(home, "data", "import", "realm-saqrih.json"));
  const log = createWriteStream(join(tmpdir(), "saqrih-keycloak-test.log"));
  const kc = spawn(win ? "cmd.exe" : "sh", [...(win ? ["/c"] : []), join(home, "bin", win ? "kc.bat" : "kc.sh"), "start-dev", "--import-realm", "--db=dev-mem", "--http-host=127.0.0.1", "--http-port=3183"], {
    env: {
      ...process.env, KC_BOOTSTRAP_ADMIN_USERNAME: "admin", KC_BOOTSTRAP_ADMIN_PASSWORD: PW,
      SAQRIH_CLIENT_SECRET: "s3cret", SAQRIH_INVITE_SECRET: "inv1te", SAQRIH_WEB_URL: WEB, SAQRIH_SMTP_HOST: "127.0.0.1", SAQRIH_SMTP_PORT: "3184",
      SAQRIH_SMTP_FROM: "no-reply@sample.test", SAQRIH_SMTP_AUTH: "false", SAQRIH_SMTP_STARTTLS: "false",
    },
    detached: !win,
  });
  kc.stdout.pipe(log);
  kc.stderr.pipe(log);
  procs.push(kc);

  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed();
  await waitFor(`${KC}/realms/saqrih`, 240);

  const oidc = { OIDC_ISSUER: `${KC}/realms/saqrih`, OIDC_CLIENT_ID: "saqrih-web", OIDC_MOBILE_CLIENT_ID: "saqrih-mobile" };
  procs.push(
    spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], {
      env: {
        ...process.env, ...oidc, NODE_ENV: "test", PORT: "3181", LOG_LEVEL: "silent", DEV_AUTH_ENABLED: "false",
        DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
        DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
        STORAGE_DIR: mkdtempSync(join(tmpdir(), "saqrih-webtest7-")),
      },
      stdio: "ignore",
    }),
  );
  procs.push(
    spawn(process.execPath, [join(root, "apps", "worker", "dist", "main.js")], {
      env: {
        ...process.env, ...oidc, NODE_ENV: "test", LOG_LEVEL: "silent", DEV_AUTH_ENABLED: "false", KEYCLOAK_INVITE_SECRET: "inv1te", WORKER_POLL_MS: "300",
        DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
        DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
        DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
        STORAGE_DIR: mkdtempSync(join(tmpdir(), "saqrih-webtest7w-")),
      },
      stdio: "ignore",
    }),
  );
  const webEnv = { ...process.env, ...oidc, OIDC_CLIENT_SECRET: "s3cret", OIDC_MFA_SETUP: "kc_action=CONFIGURE_TOTP", WEB_PUBLIC_URL: WEB, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "" };
  delete webEnv.NODE_ENV;
  procs.push(spawn(process.execPath, [join(here, "..", "node_modules", "next", "dist", "bin", "next"), "start", "-p", "3182", "-H", "127.0.0.1"], { cwd: join(here, ".."), env: webEnv, stdio: "ignore" }));
  await waitFor(`${API}/health`, 60);
  await waitFor(`${WEB}/sign-in`, 60);

  const t = await fetch(`${KC}/realms/master/protocol/openid-connect/token`, { method: "POST", body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: PW }) });
  adminToken = (await t.json()).access_token;
  assert.ok(adminToken);
});
after(() => {
  for (const p of procs) {
    if (p !== procs[0]) p.kill();
    else if (win) spawnSync("taskkill", ["/PID", String(p.pid), "/T", "/F"]);
    else process.kill(-p.pid);
  }
  smtp?.close();
});

/** A very small browser: cookies, redirects and forms. */
function browser() {
  const jar = new Map();
  const b = {
    url: "", html: "", jar,
    async open(url, init = {}) {
      for (let i = 0; i < 15; i += 1) {
        const port = new URL(url).port;
        const cookie = [...jar].filter(([k]) => k.startsWith(`${port} `)).map(([k, v]) => `${k.slice(port.length + 1)}=${v}`).join("; ");
        const r = await fetch(url, { redirect: "manual", ...init, headers: { cookie, ...init.headers } });
        for (const c of r.headers.getSetCookie()) {
          const [, k, v] = /^([^=]+)=([^;]*)/.exec(c);
          if (!v || /max-age=0/i.test(c)) jar.delete(`${port} ${k}`);
          else jar.set(`${port} ${k}`, v);
        }
        b.url = url;
        b.status = r.status;
        b.html = await r.text();
        const to = r.headers.get("location");
        if (!to) return b;
        if (/^com\.saqrih\.one:/.test(to)) return Object.assign(b, { url: to }); // the phone opens the app here
        url = new URL(to, url).toString();
        init = {};
      }
      throw new Error("too many redirects");
    },
    submit(fields) {
      const form = /<form[^>]*action="([^"]+)"/.exec(b.html);
      assert.ok(form, `no form at ${b.url}: ${b.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 400)}`);
      const hidden = [...b.html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map(([x]) => [/name="([^"]*)"/.exec(x)?.[1], /value="([^"]*)"/.exec(x)?.[1] ?? ""]).filter(([n]) => n);
      return b.open(new URL(form[1].replace(/&amp;/g, "&"), b.url).toString(), { method: "POST", body: new URLSearchParams({ ...Object.fromEntries(hidden), ...fields }) });
    },
    signedIn: () => jar.has("3182 saqrih_session"),
  };
  return b;
}
const at = (b) => new URL(b.url).pathname + new URL(b.url).search;

/** Opens the link in an email from Keycloak, in a new browser. */
async function openLink(mail) {
  const b = browser();
  await b.open(/http:\/\/127\.0\.0\.1:3183\/\S+action-token\S+/.exec(mail)[0].replace(/["<>].*$/, ""));
  const next = /href="([^"]*action-token[^"]*)"/.exec(b.html); // "click here to proceed"
  if (next) await b.open(new URL(next[1].replace(/&amp;/g, "&"), b.url).toString());
  return b;
}
const totpKey = (b) => {
  const m = /name="totpSecret"[^>]*value="([^"]+)"|value="([^"]+)"[^>]*name="totpSecret"/.exec(b.html);
  return m && (m[1] ?? m[2]);
};

/** The operator creates the account; the person confirms the email and chooses a password from the emailed link. */
async function createAccount(email) {
  assert.equal((await admin("/users", "POST", { username: email, email, enabled: true, firstName: "Sample", lastName: "Person" })).status, 201);
  const [u] = await (await admin(`/users?email=${encodeURIComponent(email)}&exact=true`)).json();
  assert.equal(u.emailVerified, false);
  const n = mails.length;
  const sent = await admin(`/users/${u.id}/execute-actions-email`, "PUT", ["VERIFY_EMAIL", "UPDATE_PASSWORD"]);
  assert.ok(sent.ok, await sent.text());
  const b = await openLink(mails[n]);
  await b.submit({ "password-new": PW, "password-confirm": PW });
  assert.equal((await (await admin(`/users/${u.id}`)).json()).emailVerified, true);
}

async function password(b, email, pw = PW, path = "/auth/oidc/start") {
  await b.open(`${WEB}${path}`);
  return b.submit({ username: email, password: pw });
}
const totp = (secret, step = 0) => {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + step));
  const h = createHmac("sha1", secret).update(m).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const person = (role) => s.users.find((u) => u.orgKey === "A" && u.roleKey === role).email;

test("account from an emailed link, sign in with a password, use the app; a second person on the same browser must sign in", { skip }, async () => {
  const email = person("hr_manager");
  await createAccount(email);
  const b = browser();
  await password(b, email);
  assert.equal(at(b), "/home");
  assert.equal((await b.open(`${WEB}/employees`)).status, 200);
  await b.open(`${WEB}/auth/sign-out`, { method: "POST", headers: { origin: WEB } });
  assert.equal(b.signedIn(), false);
  // The next person on this computer gets an empty form and their own account.
  const other = person("auditor");
  await createAccount(other);
  await b.open(`${WEB}/auth/oidc/start`);
  assert.match(b.html, /name="username"[^>]*type="text"|type="text"[^>]*name="username"/);
  await b.submit({ username: other, password: PW });
  assert.equal(at(b), "/home");
  const me = await (await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${b.jar.get("3182 saqrih_session")}` } })).json();
  assert.equal(me.user.id, s.users.find((u) => u.email === other).id);
});

test("an admin without two-step verification is sent to set it up, then signs in with a code", { skip }, async () => {
  const email = person("company_admin");
  await createAccount(email);
  const b = browser();
  await password(b, email);
  assert.equal(at(b), "/sign-in?error=mfa_required");
  assert.ok(b.html.includes('href="/auth/oidc/start?setup=mfa"'));

  await password(b, email, PW, "/auth/oidc/start?setup=mfa");
  const key = totpKey(b);
  assert.ok(key, b.url);
  await b.submit({ totp: totp(key), userLabel: "phone" });
  assert.equal(at(b), "/sign-in?again=1");

  await password(b, email);
  assert.match(b.html, /name="otp"/);
  await b.submit({ otp: "000000" });
  assert.match(b.html, /name="otp"/); // wrong code: still asked
  await b.submit({ otp: totp(key, 1) }); // the next code: each code works once
  assert.equal(at(b), "/home");
  assert.equal((await b.open(`${WEB}/employees`)).status, 200);
  adminBrowser = b;
});

/** Invites from the Members page; returns the email Keycloak sends, or undefined if none comes. */
async function invite(email, roleKey, wait = 30_000) {
  await adminBrowser.open(`${WEB}/actions/members/invite`, { method: "POST", headers: { origin: WEB }, body: new URLSearchParams({ email, roleKey, back: "/settings/members" }) });
  assert.equal(at(adminBrowser), "/settings/members?flash=saved");
  return mailTo(email, wait);
}
async function mailTo(email, wait = 30_000) {
  for (const end = Date.now() + wait; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const m = mails.find((x) => new RegExp(`^To: .*${email}`, "im").test(x));
    if (m) return m;
  }
}

test("an invitation from the Members page creates the account, emails the link, and ends in the workspace", { skip }, async () => {
  for (const [email, role] of [["new.officer@sample.test", "pro_officer"], ["new.admin@sample.test", "company_admin"]]) {
    const mail = await invite(email, role);
    assert.ok(mail, `no email for ${email}`);
    const b = await openLink(mail);
    let key = null;
    const seen = [];
    for (let i = 0; i < 5 && /<form[^>]*action=/.test(b.html); i += 1) {
      if (/name="password-new"/.test(b.html)) {
        seen.push("password");
        await b.submit({ "password-new": PW, "password-confirm": PW });
      } else if (totpKey(b)) {
        seen.push("code");
        key = totpKey(b);
        await b.submit({ totp: totp(key), userLabel: "phone" });
      } else if (/name="firstName"/.test(b.html)) {
        seen.push("name");
        // They cannot move the account to somebody else's address.
        await b.submit({ firstName: "New", lastName: "Colleague", email: "someone.else@sample.test", username: "someone.else@sample.test" });
      } else assert.fail(`unexpected page ${b.url}`);
    }
    assert.deepEqual(seen.sort(), role === "company_admin" ? ["code", "name", "password"] : ["name", "password"]);
    assert.ok(b.html.includes(`${WEB}/sign-in`), "a link back to the app");
    assert.equal((await (await admin("/users?email=someone.else@sample.test&exact=true")).json()).length, 0);
    await password(b, email);
    if (key) await b.submit({ otp: totp(key, 1) });
    assert.equal(at(b), "/home");
    assert.equal((await b.open(`${WEB}/employees`)).status, 200);
  }
});

test("staff create a company and its first admin is emailed; an employee's self-service invitation is emailed", { skip }, async () => {
  const staff = s.users.find((u) => u.roleKey === "platform_admin").email;
  await createAccount(staff);
  const b = browser();
  await password(b, staff, PW, "/auth/oidc/start?setup=mfa");
  const key = totpKey(b);
  await b.submit({ totp: totp(key), userLabel: "phone" });
  await password(b, staff);
  await b.submit({ otp: totp(key, 1) });
  const form = (br, path, f) => br.open(`${WEB}/actions/${path}`, { method: "POST", headers: { origin: WEB }, body: new URLSearchParams(f) });
  await form(b, "platform/create", { kind: "company", legalName: "Keycloak Made Trading", crNo: "KC-101", adminEmail: "founder@sample.test", back: "/platform/orgs" });
  assert.equal(at(b), "/platform/orgs?flash=saved");
  const e = s.employees.filter((x) => x.orgKey === "A")[5].id;
  await form(adminBrowser, "employees/selfService", { id: e, email: "worker@sample.test", back: `/employees/${e}` });
  for (const email of ["founder@sample.test", "worker@sample.test"]) {
    const mail = await mailTo(email);
    assert.ok(mail, `no email for ${email}`);
    assert.match((await openLink(mail)).html, /<form[^>]*action=/);
  }
});

test("someone with a Keycloak account but no invitation gets no access", { skip }, async () => {
  await createAccount("stranger@sample.test");
  const b = browser();
  await password(b, "stranger@sample.test");
  assert.equal(at(b), "/sign-in?error=not_invited");
  assert.equal(b.signedIn(), false);
  // Once invited, the account they already have works. (They get a plain email, not another set-up link.)
  const before = mails.length;
  mails.forEach((_, i) => (mails[i] = "")); // only new emails count
  assert.equal(await invite("stranger@sample.test", "pro_officer", 4000), undefined);
  assert.equal(mails.length, before);
  const db = new pg.Client({ connectionString: `postgres://saqrih_owner:dev-owner-pw@127.0.0.1:5432/${DB}` });
  await db.connect();
  const jobs = (await db.query("select j.status, j.last_error from job j join membership m on m.id = (j.payload->>'membershipId')::uuid where m.invited_email = 'stranger@sample.test'").finally(() => db.end())).rows;
  assert.deepEqual(jobs, [{ status: "done", last_error: null }]);
  await password(b, "stranger@sample.test");
  assert.equal(at(b), "/home");
});

test("the mobile app signs in with its own code: no secret, a browser sign-in, and a session that sign-out ends", { skip }, async () => {
  const { signInWithProvider } = await import(pathToFileURL(join(root, "apps", "mobile", "src", "lib", "oidc.ts")).href);
  const email = s.users.find((u) => u.orgKey === "B" && u.roleKey === "hr_manager").email;
  await createAccount(email);
  const phone = browser();
  const signIn = (change = (url) => url) =>
    signInWithProvider({
      issuer: `${KC}/realms/saqrih`, clientId: "saqrih-mobile", redirectUri: "com.saqrih.one://signed-in", apiUrl: API,
      random: () => randomBytes(32).toString("base64url"),
      sha256: async (text) => createHash("sha256").update(text).digest("base64url"),
      browser: async (url) => {
        await phone.open(url);
        await phone.submit({ username: email, password: PW }); // asked every time: the provider's session was ended
        return change(phone.url);
      },
    });
  const me = (token) => fetch(`${API}/me`, { headers: { authorization: `Bearer ${token}` } });
  const { token } = await signIn();
  assert.equal((await me(token)).status, 200);
  await assert.rejects(signIn((url) => url.replace(/state=[^&]+/, "state=forged")), /sign_in_failed/);
  await assert.rejects(signIn((url) => url.replace("signed-in", "elsewhere")), /sign_in_failed/);
  assert.equal(await signIn(() => null), null);
  await fetch(`${API}/auth/session`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  assert.equal((await me(token)).status, 401);
});

test("repeated wrong passwords lock the account for a while; nobody can register themselves", { skip }, async () => {
  const email = person("finance");
  await createAccount(email);
  const b = browser();
  for (let i = 0; i < 10; i += 1) await password(b, email, "wrong-password-1");
  await password(b, email);
  assert.equal(b.signedIn(), false);
  assert.match(b.html, /name="password"/);
  assert.ok(!/registration/.test(b.html));
});
