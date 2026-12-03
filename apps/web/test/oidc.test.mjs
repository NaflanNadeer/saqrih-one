// M9.1: the whole sign-in through the real web and API servers, with a local stand-in OIDC provider.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const jose = createRequire(join(root, "apps", "api", "package.json"))("jose");
const [API, WEB, IDP] = [3161, 3162, 3163].map((p) => `http://127.0.0.1:${p}`);
const DB = "saqrih_webtest6";
const procs = [];
const codes = new Map();
let idp, s, email;

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

before(async () => {
  const { publicKey, privateKey } = await jose.generateKeyPair("RS256");
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  idp = createServer(async (req, res) => {
    const u = new URL(req.url, IDP);
    const json = (o, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (u.pathname === "/jwks") return json({ keys: [jwk] });
    if (u.pathname.startsWith("/.well-known")) return json({ issuer: IDP, jwks_uri: `${IDP}/jwks`, authorization_endpoint: `${IDP}/authorize`, token_endpoint: `${IDP}/token` });
    if (u.pathname === "/authorize") {
      const code = randomUUID();
      codes.set(code, Object.fromEntries(u.searchParams));
      return res.writeHead(302, { location: `${u.searchParams.get("redirect_uri")}?code=${code}&state=${u.searchParams.get("state")}` }).end();
    }
    let raw = "";
    for await (const c of req) raw += c;
    const f = new URLSearchParams(raw);
    const q = codes.get(f.get("code"));
    codes.delete(f.get("code"));
    const pkce = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
    const basic = `Basic ${Buffer.from("saqrih-web:s3cret").toString("base64")}`;
    if (!q || pkce !== q.code_challenge || f.get("redirect_uri") !== q.redirect_uri || req.headers.authorization !== basic) return json({ error: "invalid_grant" }, 400);
    const id_token = await new jose.SignJWT({ sub: email, email, email_verified: true, nonce: q.nonce, amr: ["mfa"] })
      .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(IDP).setAudience("saqrih-web").setIssuedAt().setExpirationTime("5m").sign(privateKey);
    return json({ id_token, token_type: "Bearer", access_token: "unused" });
  });
  await new Promise((r) => idp.listen(3163, "127.0.0.1", r));

  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed();
  const oidc = { OIDC_ISSUER: IDP, OIDC_CLIENT_ID: "saqrih-web" };
  procs.push(
    spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], {
      env: {
        ...process.env, ...oidc, NODE_ENV: "test", PORT: "3161", LOG_LEVEL: "silent", DEV_AUTH_ENABLED: "false",
        DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
        DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
        STORAGE_DIR: mkdtempSync(join(tmpdir(), "saqrih-webtest6-")),
      },
      stdio: "ignore",
    }),
  );
  const webEnv = { ...process.env, ...oidc, OIDC_CLIENT_SECRET: "s3cret", WEB_PUBLIC_URL: WEB, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "" };
  delete webEnv.NODE_ENV;
  procs.push(spawn(process.execPath, [join(here, "..", "node_modules", "next", "dist", "bin", "next"), "start", "-p", "3162", "-H", "127.0.0.1"], { cwd: join(here, ".."), env: webEnv, stdio: "ignore" }));
  await waitFor(`${API}/health`);
  await waitFor(`${WEB}/sign-in`);
});
after(() => {
  for (const p of procs) p.kill();
  idp?.closeAllConnections();
  idp?.close();
});

const go = (url, cookie = "", init = {}) => fetch(url, { redirect: "manual", ...init, headers: { cookie, ...init.headers } });
const cookieOf = (r, name) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? "";

/** Follows the sign-in as a browser would; returns the callback's response. */
async function signIn(as) {
  email = as;
  const start = await go(`${WEB}/auth/oidc/start`);
  const flow = cookieOf(start, "saqrih_oidc").split(";")[0];
  const back = await go(start.headers.get("location"));
  return { flow, callback: back.headers.get("location"), res: await go(back.headers.get("location"), flow) };
}

test("sign in through the provider, use the app, sign out: the old cookie is dead", async () => {
  assert.ok((await (await go(`${WEB}/sign-in`)).text()).includes('href="/auth/oidc/start"'));
  const { res } = await signIn(s.users.find((u) => u.orgKey === "A" && u.roleKey === "hr_manager").email);
  assert.equal(res.headers.get("location"), "/home");
  const set = cookieOf(res, "saqrih_session");
  assert.match(set, /HttpOnly; SameSite=Lax; Max-Age=28800; Secure/);
  const c = set.split(";")[0];
  assert.equal((await go(`${WEB}/employees`, c)).status, 200);
  const out = await go(`${WEB}/auth/sign-out`, c, { method: "POST", headers: { origin: WEB } });
  assert.equal(out.headers.get("location"), "/sign-in");
  const dead = await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${c.split("=")[1]}` } });
  assert.equal(dead.status, 401);
});

test("switching workspace moves the real session", async () => {
  const c = cookieOf((await signIn(s.multi.email)).res, "saqrih_session").split(";")[0];
  const me = async () => (await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${c.split("=")[1]}` } })).json();
  const m = await me();
  const orgId = m.workspaces.find((w) => w.orgId !== m.activeOrgId).orgId;
  const r = await go(`${WEB}/auth/switch`, c, { method: "POST", headers: { origin: WEB, "content-type": "application/x-www-form-urlencoded" }, body: `orgId=${orgId}` });
  assert.equal(r.headers.get("location"), "/home");
  assert.equal((await me()).activeOrgId, orgId);
});

test("someone without an invitation is told so; a callback from another browser or with a wrong state is refused", async () => {
  const { res, callback, flow } = await signIn("stranger@sample.test");
  assert.equal(res.headers.get("location"), "/sign-in?error=not_invited");
  assert.equal(cookieOf(res, "saqrih_session"), "");
  assert.ok((await (await go(`${WEB}/sign-in?error=not_invited`)).text()).includes("has no invitation"));
  for (const [url, cookie] of [[callback, ""], [callback.replace(/state=.*/, "state=x"), flow]]) {
    assert.equal((await go(url, cookie)).headers.get("location"), "/sign-in?error=sign_in_failed");
  }
});
