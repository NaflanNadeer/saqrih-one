import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { loadConfig } from "@saqrih/config";
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from "jose";
import request from "supertest";
import { v7 as uuidv7 } from "uuid";
import { createApp } from "../src/app";
import { createLogger } from "../src/logging/logger";
import { APP_URL, OWNER_URL, SECRET, STORAGE_DIR, TEST_MASTER_KEY, loadSeed, orgId, token, user, withDb, type Seed } from "./helpers";

// M9.1 (ADR-019): sign-in through a standard OIDC provider. The provider here is a local stand-in.
let app: INestApplication;
let idp: Server;
let http: ReturnType<typeof request>;
let issuer: string;
let key: KeyLike;
let s: Seed;
let a: string;
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const env = () => ({ NODE_ENV: "test", DATABASE_APP_URL: APP_URL, DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, STORAGE_DIR, LOG_LEVEL: "silent", OIDC_ISSUER: issuer, OIDC_CLIENT_ID: "saqrih-web" });
const unique = () => `oidc-${uuidv7().slice(-10)}`;

async function idToken(claims: Record<string, unknown>, o: { key?: KeyLike; aud?: string | string[]; iss?: string; iat?: number } = {}) {
  const iat = o.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(o.iss ?? issuer).setAudience(o.aud ?? "saqrih-web").setIssuedAt(iat).setExpirationTime(iat + 3600).sign(o.key ?? key);
}
async function signIn(claims: Record<string, unknown>, o: Parameters<typeof idToken>[1] = {}) {
  const nonce = uuidv7();
  return http.post("/auth/session").send({ idToken: await idToken({ email_verified: true, amr: ["pwd", "mfa"], nonce, ...claims }, o), nonce });
}
const invite = (email: string, role: string) =>
  withDb(OWNER_URL, (c) =>
    c.query("insert into membership (id, org_id, invited_email, role_id, status) values ($1, $2, $3, (select id from role where key = $4 and org_id is null), 'invited')", [uuidv7(), a, email, role]),
  );

beforeAll(async () => {
  s = loadSeed();
  a = orgId(s, "A");
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  idp = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/jwks" ? { keys: [jwk] } : { issuer, jwks_uri: `${issuer}/jwks` }));
  });
  await new Promise<void>((r) => idp.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  app = await createApp(loadConfig(env()), createLogger("silent"));
  await app.init();
  http = request(app.getHttpServer());
});
afterAll(async () => {
  await app.close();
  idp.closeAllConnections();
  idp.close();
});

test("an existing user signs in by verified email, works in their organisation, and sign-out ends it at once", async () => {
  const hr = user(s, "A", "hr_manager");
  const r = await signIn({ sub: unique(), email: hr.email.toUpperCase() });
  expect(r.status).toBe(200);
  const t = r.body.token as string;
  expect((await http.get("/me").set(bearer(t))).body).toMatchObject({ user: { id: hr.id }, activeOrgId: a });
  expect((await http.get(`/orgs/${a}/employees`).set(bearer(t))).status).toBe(200);
  expect((await http.get(`/orgs/${orgId(s, "B")}/employees`).set(bearer(t))).status).toBe(404);
  expect((await http.put("/auth/session").set(bearer(t)).send({ orgId: orgId(s, "B") })).status).toBe(404);
  expect((await http.put("/auth/session").set(bearer(t)).send({ orgId: a })).status).toBe(200);
  expect((await http.delete("/auth/session").set(bearer(t))).status).toBe(200);
  expect((await http.get("/me").set(bearer(t))).status).toBe(401);
  // Another provider account that later gets the same address does not become this user.
  expect((await signIn({ sub: unique(), email: hr.email })).status).toBe(403);
});

test("switching workspace: someone in two organisations moves between them", async () => {
  const t = (await signIn({ sub: unique(), email: s.multi.email })).body.token as string;
  const me = (await http.get("/me").set(bearer(t))).body;
  const other = me.workspaces.find((w: { orgId: string }) => w.orgId !== me.activeOrgId).orgId;
  expect((await http.put("/auth/session").set(bearer(t)).send({ orgId: other })).status).toBe(200);
  expect((await http.get("/me").set(bearer(t))).body.activeOrgId).toBe(other);
});

test("bad ID tokens are refused: wrong key, audience, issuer, azp, age, nonce, HS256, and a replay", async () => {
  const c = { sub: unique(), email: user(s, "A", "finance").email };
  const wrong = (await generateKeyPair("RS256")).privateKey;
  for (const o of [{ key: wrong }, { aud: "other-app" }, { iss: "https://evil.test" }, { iat: Math.floor(Date.now() / 1000) - 900 }, { aud: ["saqrih-web", "other-app"] }]) {
    expect((await signIn(c, o)).status).toBe(401);
  }
  expect((await signIn({ ...c, azp: "other-app" })).status).toBe(401);
  expect((await signIn({ ...c, nonce: uuidv7() })).status).toBe(401);
  const nonce = uuidv7();
  const hs = await new SignJWT({ ...c, nonce }).setProtectedHeader({ alg: "HS256" }).setIssuer(issuer).setAudience("saqrih-web").setIssuedAt().setExpirationTime("5m").sign(new TextEncoder().encode(SECRET));
  expect((await http.post("/auth/session").send({ idToken: hs, nonce })).status).toBe(401);
  const good = { idToken: await idToken({ ...c, email_verified: true, nonce }), nonce };
  expect((await http.post("/auth/session").send(good)).status).toBe(200);
  expect((await http.post("/auth/session").send(good)).status).toBe(401);
  // Development tokens mean nothing here.
  expect((await http.get("/me").set(bearer(await token(user(s, "A", "hr_manager").id, a)))).status).toBe(401);
});

test("only invited people with a verified email get in; an invited admin must use MFA", async () => {
  const email = `${unique()}@sample.test`;
  const sub = unique();
  expect((await signIn({ sub, email })).body.error).toBe("not_invited");
  await invite(email, "company_admin");
  expect((await signIn({ sub, email, email_verified: false })).status).toBe(403);
  expect((await signIn({ sub, email, email_verified: "true" })).status).toBe(403);
  const weak = (await signIn({ sub, email, amr: ["pwd"], name: "Sample Admin" })).body.token as string;
  const denied = await http.get(`/orgs/${a}/employees`).set(bearer(weak));
  expect([denied.status, denied.body.error]).toEqual([401, "mfa_required"]);
  const strong = (await signIn({ sub, email })).body.token as string;
  expect((await http.get(`/orgs/${a}/employees`).set(bearer(strong))).status).toBe(200);
});

test("an invited worker is linked to their own employee record on first sign-in", async () => {
  const email = `${unique()}@sample.test`;
  const e = s.employees.filter((x) => x.orgKey === "A")[9]!;
  await invite(email, "employee_self");
  await withDb(OWNER_URL, (c) => c.query("update employee set self_invite_email = $2 where id = $1", [e.id, email]));
  const t = (await signIn({ sub: unique(), email })).body.token as string;
  const self = await http.get(`/orgs/${a}/self`).set(bearer(t));
  expect(self.status).toBe(200);
  expect(JSON.stringify(self.body)).toContain(e.fullName);
  expect((await http.get(`/orgs/${a}/employees`).set(bearer(t))).status).toBe(403);
});

test("the app role cannot read sessions or identities; an expired session is refused; unsafe config is refused", async () => {
  await withDb(APP_URL, async (c) => {
    await expect(c.query("select * from auth_session")).rejects.toThrow(/permission denied/);
    await expect(c.query("select * from user_identity")).rejects.toThrow(/permission denied/);
  });
  const t = (await signIn({ sub: unique(), email: user(s, "B", "hr_manager").email })).body.token as string;
  expect((await http.get("/me").set(bearer(t))).status).toBe(200);
  await withDb(OWNER_URL, (c) => c.query("update auth_session set expires_at = now() - interval '1 second' where user_id = $1", [user(s, "B", "hr_manager").id]));
  expect((await http.get("/me").set(bearer(t))).status).toBe(401);
  expect(() => loadConfig({ ...env(), OIDC_ISSUER: "http://idp.example.com" })).toThrow(/https/);
  expect(() => loadConfig({ ...env(), DEV_AUTH_ENABLED: "true", DEV_AUTH_SECRET: SECRET })).toThrow(/cannot both/);
});

describe("M9.4 removing access", () => {
  const join = async (role: string, amr = ["pwd", "mfa"]) => {
    const claims = { sub: unique(), email: `${unique()}@sample.test`, amr };
    await invite(claims.email, role);
    const r = await signIn(claims);
    const id = await withDb(OWNER_URL, async (c) => (await c.query("select id from membership where invited_email = $1", [claims.email])).rows[0].id as string);
    return { id, claims, userId: r.body.userId as string, auth: bearer(r.body.token as string), signIn: async () => bearer((await signIn(claims)).body.token as string) };
  };
  const patch = (auth: { Authorization: string }, id: string, body: object) => http.patch(`/orgs/${a}/members/${id}`).set(auth).send(body);
  const see = async (auth: { Authorization: string }) => (await http.get(`/orgs/${a}/employees`).set(auth)).status;

  test("suspending signs the person out at once; signing in again shows nothing until access is restored", async () => {
    const [admin, hr] = [await join("company_admin"), await join("hr_manager")];
    expect(await see(hr.auth)).toBe(200);
    expect((await patch(admin.auth, hr.id, { status: "suspended" })).status).toBe(204);
    expect((await http.get("/me").set(hr.auth)).status).toBe(401);
    const back = await hr.signIn();
    expect((await http.get("/me").set(back)).body.workspaces).toEqual([]);
    expect(await see(back)).toBe(404);
    expect((await patch(admin.auth, hr.id, { status: "active" })).status).toBe(204);
    expect(await see(await hr.signIn())).toBe(200);
  });

  test("a session in another company survives", async () => {
    const admin = await join("company_admin");
    const t = (await signIn({ sub: `m94-${unique()}`, email: s.multi.email })).body.token as string | undefined;
    // An earlier test may already have linked this person to another provider account: then make a session directly.
    const other = s.memberships.find((m) => m.userId === s.multi.id && m.orgId !== a)!.orgId;
    const hash = (v: string) => createHash("sha256").update(v).digest("hex");
    const tok = t ?? unique();
    await withDb(OWNER_URL, (c) =>
      t
        ? c.query("update auth_session set org_id = $2 where token_hash = $1", [hash(tok), other])
        : c.query("insert into auth_session (token_hash, nonce_hash, user_id, org_id, mfa, expires_at) values ($1, $2, $3, $4, true, now() + interval '1 hour')", [hash(tok), unique(), s.multi.id, other]),
    );
    const id = s.memberships.find((m) => m.userId === s.multi.id && m.orgId === a)!.id;
    expect((await patch(admin.auth, id, { status: "suspended" })).status).toBe(204);
    const me = await http.get("/me").set(bearer(tok));
    expect([me.status, me.body.activeOrgId]).toEqual([200, other]);
    expect((await http.put("/auth/session").set(bearer(tok)).send({ orgId: a })).status).toBe(404);
    expect((await patch(admin.auth, id, { status: "active" })).status).toBe(204);
  });

  test("a role change takes effect at once, and an admin role needs two-step verification", async () => {
    const [admin, p] = [await join("company_admin"), await join("hr_manager", ["pwd"])];
    expect((await http.get(`/orgs/${a}/members`).set(p.auth)).status).toBe((await patch(p.auth, admin.id, { status: "suspended" })).status === 403 ? 200 : 0);
    expect((await patch(admin.auth, p.id, { roleKey: "company_admin" })).status).toBe(204);
    expect((await http.get(`/orgs/${a}/members`).set(p.auth)).body.error).toBe("mfa_required");
  });

  test("refused: yourself, another company's member, unfit roles, workers, unclear requests", async () => {
    const [admin, worker] = [await join("company_admin"), await join("employee_self")];
    const other = s.memberships.find((m) => m.orgId === orgId(s, "B"))!.id;
    expect((await patch(admin.auth, admin.id, { status: "suspended" })).status).toBe(404);
    expect((await patch(admin.auth, other, { status: "suspended" })).status).toBe(404);
    expect((await patch(admin.auth, worker.id, { roleKey: "hr_manager" })).body.error).toBe("role_not_allowed");
    const hr = await join("hr_manager");
    expect((await patch(admin.auth, hr.id, { roleKey: "agency_owner" })).body.error).toBe("role_not_allowed");
    for (const body of [{}, { roleKey: "auditor", status: "active" }, { status: "invited" }]) expect((await patch(admin.auth, hr.id, body)).status).toBe(400);
    expect((await patch(admin.auth, worker.id, { status: "suspended" })).status).toBe(204); // workers can be suspended
    // The database refuses too.
    await withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [user(s, "A", "company_admin").id, a]);
      expect((await c.query("update membership set status = 'suspended' where user_id = $1", [user(s, "A", "company_admin").id])).rowCount).toBe(0);
      await expect(c.query("update membership set user_id = $1 where id = $2", [user(s, "A", "company_admin").id, hr.id])).rejects.toThrow(/permission denied/);
      await c.query("rollback");
    });
  });

  test("two admins suspending each other at the same moment: one of them stays", async () => {
    for (let i = 0; i < 5; i++) {
      const [x, y] = [await join("company_admin"), await join("company_admin")];
      const r = await Promise.all([patch(x.auth, y.id, { status: "suspended" }), patch(y.auth, x.id, { status: "suspended" })]);
      expect(r.filter((q) => q.status === 204)).toHaveLength(1);
    }
  });
});

describe("M9.5 new organisations and leavers", () => {
  const staff = async () => bearer((await signIn({ sub: "m95-staff", email: s.users.find((u) => u.roleKey === "platform_admin")!.email })).body.token as string);
  const p = () => orgId(s, "P");

  test("staff create a company; its first admin joins; after that staff cannot add another", async () => {
    const auth = await staff();
    const crNo = unique();
    const [wrong, right] = [`${unique()}@sample.test`, `${unique()}@sample.test`];
    const body = { kind: "company", legalName: "New Sample Trading", crNo, adminEmail: wrong };
    const r = await http.post(`/orgs/${p()}/platform/orgs`).set(auth).send(body);
    expect(r.status).toBe(201);
    expect((await http.post(`/orgs/${p()}/platform/orgs`).set(auth).send(body)).body.error).toBe("cr_in_use");
    const id = r.body.id as string;
    const again = (adminEmail: string) => http.post(`/orgs/${p()}/platform/orgs/${id}/invite-admin`).set(auth).send({ adminEmail });
    expect((await again(wrong)).body.error).toBe("recently_sent");
    expect((await again(right)).status).toBe(204);
    expect((await signIn({ sub: unique(), email: wrong })).status).toBe(403); // the corrected address replaced it
    const admin = bearer((await signIn({ sub: unique(), email: right })).body.token as string);
    const members = await http.get(`/orgs/${id}/members`).set(admin);
    expect(members.body.items).toMatchObject([{ role: "company_admin", self: true }]);
    expect((await http.post(`/orgs/${id}/members`).set(admin).send({ email: `${unique()}@sample.test`, roleKey: "hr_manager" })).status).toBe(201);
    expect((await again(`${unique()}@sample.test`)).body.error).toBe("already_joined");
    const jobs = await withDb(OWNER_URL, async (c) => (await c.query("select 1 from job where org_id = $1 and kind = 'member.invite'", [id])).rowCount);
    expect(jobs).toBe(3);
    // Staff created it but cannot open it.
    expect((await http.get(`/orgs/${id}/members`).set(auth)).status).toBe(404);
  });

  test("customers cannot create organisations, through the API or the database", async () => {
    const email = `${unique()}@sample.test`;
    await invite(email, "company_admin");
    const auth = bearer((await signIn({ sub: unique(), email })).body.token as string);
    const body = { kind: "company", legalName: "X", crNo: unique(), adminEmail: email };
    expect((await http.post(`/orgs/${a}/platform/orgs`).set(auth).send(body)).status).toBe(403);
    await withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [user(s, "A", "company_admin").id, a]);
      await expect(c.query("select app_platform_create_org($1, 'company', 'X', 'x', $2, 'x@sample.test')", [uuidv7(), uuidv7()])).rejects.toThrow(/platform organisation required/);
      await c.query("rollback");
    });
  });

  test("marking a worker as left signs them out; HR can restore access only after changing that; invitations are cancelled", async () => {
    const hrEmail = `${unique()}@sample.test`;
    await invite(hrEmail, "hr_manager");
    const hr = bearer((await signIn({ sub: unique(), email: hrEmail })).body.token as string);
    const e = { id: (await http.post(`/orgs/${a}/employees`).set(hr).send({ staffNo: `LV-${Date.now()}`, fullName: "Leaving Sample", status: "active" })).body.id as string };
    const url = `/orgs/${a}/employees/${e.id}`;
    const setStatus = async (status: string) => {
      const version = (await http.get(url).set(hr)).body.version as number;
      expect((await http.patch(url).set(hr).send({ version, status })).status).toBe(200);
    };
    const access = async () => (await http.get(`${url}/self-service`).set(hr)).body.status as string;
    const email = `${unique()}@sample.test`;
    const grant = () => http.post(`${url}/self-service`).set(hr).send({ email });

    expect((await grant()).body.status).toBe("invited");
    await setStatus("left");
    expect(await access()).toBe("none");
    expect((await signIn({ sub: "m95-w0", email })).status).toBe(403);
    expect((await grant()).body.error).toBe("employee_left");

    await setStatus("active");
    await grant();
    const worker = bearer((await signIn({ sub: "m95-w", email })).body.token as string);
    expect((await http.get(`/orgs/${a}/self`).set(worker)).status).toBe(200);
    await setStatus("left");
    expect((await http.get("/me").set(worker)).status).toBe(401);
    expect(await access()).toBe("suspended");
    await setStatus("active");
    expect(await access()).toBe("suspended"); // never restored by itself
    expect((await grant()).body).toEqual({ status: "active", email });
    expect((await http.get(`/orgs/${a}/self`).set(bearer((await signIn({ sub: "m95-w", email })).body.token as string))).status).toBe(200);
    await withDb(OWNER_URL, (c) => c.query("delete from employee where id = $1", [e.id]));
  });
});

test("the mobile app's sign-in is accepted only when it is configured (M13.1)", async () => {
  const c = { sub: unique(), email: user(s, "A", "pro_officer").email, azp: "saqrih-mobile" };
  expect((await signIn(c, { aud: "saqrih-mobile" })).status).toBe(401);
  const web = http;
  const withMobile = await createApp(loadConfig({ ...env(), OIDC_MOBILE_CLIENT_ID: "saqrih-mobile" }), createLogger("silent"));
  await withMobile.init();
  http = request(withMobile.getHttpServer());
  try {
    expect((await signIn(c, { aud: "saqrih-mobile" })).status).toBe(200);
    expect((await signIn({ ...c, azp: "other-app" }, { aud: "saqrih-mobile" })).status).toBe(401);
    expect((await signIn({ ...c, azp: undefined }, { aud: "other-app" })).status).toBe(401);
  } finally {
    http = web;
    await withMobile.close();
  }
});
