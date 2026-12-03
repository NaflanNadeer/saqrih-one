import type { INestApplication } from "@nestjs/common";
import { OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, user, withDb, type Seed } from "./helpers";

// Regression tests for the three issues carried over from the M1 review (see docs/milestones/M3.md).
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const invite = (org: string, t: string, email: string, roleKey: string) =>
  http.post(`/orgs/${org}/members`).set(bearer(t)).send({ email, roleKey });

describe("audit hash chain is independent of the session time zone", () => {
  test("new events are hash_v 2 and verify in any time zone", async () => {
    // Generate fresh audit events.
    const t = await tokenFor(s, "A", "company_admin");
    await http.get(`/orgs/${orgId(s, "A")}/members`).set(bearer(t));
    await withDb(OWNER_URL, async (c) => {
      const v = await c.query("select hash_v, count(*)::int as n from audit_event group by 1");
      expect(v.rows).toEqual([{ hash_v: 2, n: expect.any(Number) }]);
      for (const tz of ["UTC", "Asia/Qatar", "Pacific/Kiritimati", "America/Los_Angeles"]) {
        await c.query(`set timezone to '${tz}'`);
        expect([tz, (await c.query("select audit_verify_chain() as broken")).rows[0].broken]).toEqual([tz, null]);
      }
    });
  });

  test("a caller cannot pick the hash version", async () => {
    await withDb(OWNER_URL, async (c) => {
      await c.query("begin");
      const r = await c.query(
        "insert into audit_event (id, action, outcome, hash, hash_v) values ('01a00000-0000-7000-8000-00000000abcd', 'test.event', 'allowed', '\\x00', 1) returning hash_v",
      );
      await c.query("rollback");
      expect(r.rows[0].hash_v).toBe(2);
    });
  });
});

describe("invites: role must fit the organisation kind", () => {
  test("a company admin cannot invite agency roles; an agency owner cannot invite company roles", async () => {
    const a = await invite(orgId(s, "A"), await tokenFor(s, "A", "company_admin"), "agency.in.company@sample.test", "agency_owner");
    expect([a.status, a.body.error]).toEqual([400, "role_not_allowed"]);
    const d = await invite(orgId(s, "D"), await tokenFor(s, "D", "agency_owner"), "company.in.agency@sample.test", "company_admin");
    expect([d.status, d.body.error]).toEqual([400, "role_not_allowed"]);
    const ok = await invite(orgId(s, "D"), await tokenFor(s, "D", "agency_owner"), "new.officer@sample.test", "agency_officer");
    expect(ok.status).toBe(201);
  });
});

describe("invites: no privilege escalation", () => {
  test("an inviter can grant only roles whose permissions are a subset of their own (denials audited)", async () => {
    const a = orgId(s, "A");
    // A custom role that may invite but holds only a few permissions.
    const roleId = "00000001-0000-7000-8000-00000000c001";
    const userId = "0e000000-0000-7000-8000-00000000c001";
    await withDb(OWNER_URL, async (c) => {
      await c.query("insert into role (id, org_id, key, name, built_in) values ($1, $2, 'limited_inviter', 'Limited inviter', false)", [roleId, a]);
      for (const p of ["org.read", "member.invite", "employee.read", "employee.export", "document.read", "case.read", "case.approve", "report.read", "payroll.read", "payroll.approve"]) await c.query("insert into role_permission values ($1, $2)", [roleId, p]);
      await c.query("insert into app_user (id, email, display_name) values ($1, 'limited.inviter@sample.test', 'Limited Inviter (sample)')", [userId]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ('0a110000-0000-7000-8000-00000000c001', $1, $2, $3, 'active')", [a, userId, roleId]);
    });
    const t = await token(userId, a);
    const denialsBefore = await withDb(OWNER_URL, async (c) =>
      (await c.query("select count(*)::int as n from audit_event where org_id = $1 and action = 'member.invite' and outcome = 'denied' and resource_type = 'role'", [a])).rows[0].n,
    );
    const up = await invite(a, t, "would.be.admin@sample.test", "company_admin");
    expect([up.status, up.body.error]).toEqual([403, "role_exceeds_inviter"]);
    const hr = await invite(a, t, "would.be.hr@sample.test", "hr_manager");
    expect([hr.status, hr.body.error]).toEqual([403, "role_exceeds_inviter"]);
    // finance = org.read, employee.read, employee.export, document.read, case.read, case.approve, report.read, payroll.read, payroll.approve: all held by the inviter.
    expect((await invite(a, t, "new.finance@sample.test", "finance")).status).toBe(201);
    const denialsAfter = await withDb(OWNER_URL, async (c) =>
      (await c.query("select count(*)::int as n from audit_event where org_id = $1 and action = 'member.invite' and outcome = 'denied' and resource_type = 'role'", [a])).rows[0].n,
    );
    expect(denialsAfter).toBe(denialsBefore + 2);
  });
});

describe("invites: existing members", () => {
  test("inviting someone who is already a member (any case of the email) is a 409, not a second membership", async () => {
    const existing = user(s, "B", "pro_officer");
    const r = await invite(orgId(s, "B"), await tokenFor(s, "B", "company_admin"), existing.email.toUpperCase(), "hr_manager");
    expect([r.status, r.body.error]).toEqual([409, "already_member"]);
  });

  test("a member of another org can still be invited here (membership is per org)", async () => {
    const other = user(s, "C", "finance");
    const r = await invite(orgId(s, "B"), await tokenFor(s, "B", "company_admin"), other.email, "finance");
    expect(r.status).toBe(201);
  });
});
