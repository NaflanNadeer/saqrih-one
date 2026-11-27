import type { INestApplication } from "@nestjs/common";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, token, user, withDb, type Seed } from "./helpers";

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const auditRows = (org: string, action: string, outcome: string) =>
  withDb(OWNER_URL, async (c) =>
    (await c.query("select count(*)::int as n from audit_event where org_id = $1 and action = $2 and outcome = $3", [org, action, outcome])).rows[0].n as number,
  );

describe("permissions", () => {
  test("member without member.invite gets 403 and the attempt is audited", async () => {
    const a = orgId(s, "A");
    const before = await auditRows(a, "member.invite", "denied");
    const t = await token(user(s, "A", "hr_manager").id, a);
    const r = await http.post(`/orgs/${a}/members`).set("Authorization", `Bearer ${t}`).send({ email: "new@sample.test", roleKey: "hr_manager" });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("forbidden");
    expect(await auditRows(a, "member.invite", "denied")).toBe(before + 1);
  });

  test("agency officer lacks member.read in its own agency → 403", async () => {
    const d = orgId(s, "D");
    const t = await token(user(s, "D", "agency_officer", 1).id, d);
    expect((await http.get(`/orgs/${d}/members`).set("Authorization", `Bearer ${t}`)).status).toBe(403);
  });

  test("admin invite: 201, duplicate 409, smuggled fields 400; no email sent", async () => {
    const a = orgId(s, "A");
    const t = await token(user(s, "A", "company_admin").id, a);
    const ok = await http.post(`/orgs/${a}/members`).set("Authorization", `Bearer ${t}`).send({ email: "New.Hire@Sample.test", roleKey: "pro_officer" });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: "invited", emailSent: false });
    const dup = await http.post(`/orgs/${a}/members`).set("Authorization", `Bearer ${t}`).send({ email: "new.hire@sample.test", roleKey: "pro_officer" });
    expect(dup.status).toBe(409);
    const smuggle = await http.post(`/orgs/${a}/members`).set("Authorization", `Bearer ${t}`).send({ email: "z@sample.test", roleKey: "hr_manager", orgId: orgId(s, "B") });
    expect(smuggle.status).toBe(400);
    const badRole = await http.post(`/orgs/${a}/members`).set("Authorization", `Bearer ${t}`).send({ email: "z@sample.test", roleKey: "superuser" });
    expect(badRole.status).toBe(400);
    expect(await auditRows(a, "member.invite", "allowed")).toBeGreaterThanOrEqual(1);
  });

  test("MFA-required role without an MFA token gets 401 mfa_required", async () => {
    const a = orgId(s, "A");
    const t = await token(user(s, "A", "company_admin").id, a, false);
    const r = await http.get(`/orgs/${a}`).set("Authorization", `Bearer ${t}`);
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("mfa_required");
  });
});

describe("audit log", () => {
  test("cross-tenant attempts are recorded as denied tenant.access", async () => {
    const t = await token(user(s, "C", "auditor").id, orgId(s, "C"));
    await http.get(`/orgs/${orgId(s, "A")}`).set("Authorization", `Bearer ${t}`);
    const n = await withDb(OWNER_URL, async (c) =>
      (await c.query("select count(*)::int as n from audit_event where action='tenant.access' and outcome='denied' and resource_id=$1", [orgId(s, "A")])).rows[0].n,
    );
    expect(n).toBeGreaterThanOrEqual(1);
  });

  test("the application role cannot update or delete audit events", async () => {
    await withDb(APP_URL, async (c) => {
      await expect(c.query("update audit_event set outcome='allowed'")).rejects.toThrow(/permission denied/);
      await expect(c.query("delete from audit_event")).rejects.toThrow(/permission denied/);
      await expect(c.query("truncate audit_event")).rejects.toThrow(/permission denied/);
    });
  });

  test("hash chain verifies, and detects tampering by the owner (rolled back)", async () => {
    await withDb(OWNER_URL, async (c) => {
      expect((await c.query("select audit_verify_chain() as broken")).rows[0].broken).toBeNull();
      await c.query("begin");
      const first = (await c.query("select min(seq) as s from audit_event")).rows[0].s;
      await c.query("update audit_event set outcome = 'allowed' where seq = (select max(seq) from audit_event where outcome = 'denied')");
      const broken = (await c.query("select audit_verify_chain() as broken")).rows[0].broken;
      await c.query("rollback");
      expect(broken).not.toBeNull();
      expect(Number(broken)).toBeGreaterThanOrEqual(Number(first));
    });
  });
});
