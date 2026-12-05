import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M15.2: what a plan includes, staff overrides, global switches, maintenance, and agency client limits. Own organisations.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const org = uuidv7();
const agency = uuidv7();
const hr = uuidv7();
const owner = uuidv7();
const as = async (path: string, user = hr, o = org) => http.get(`/orgs/${o}${path}`).set("Authorization", `Bearer ${await token(user, o)}`);
const staff = async (body: object) =>
  http.post(`/orgs/${orgId(s, "P")}/platform/billing/features`).set("Authorization", `Bearer ${await tokenFor(s, "P", "platform_admin")}`).send(body);
const plan = (p: string) => withDb(OWNER_URL, (c) => c.query("update subscription set plan = $2 where org_id = $1", [org, p]));
const month = new Date().toISOString().slice(0, 7);

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Features Test (sample)', $2), ($3, 'agency', 'Features Agency (sample)', $4)",
      [org, `S-${org.slice(-8)}`, agency, `S-${agency.slice(-8)}`]);
    for (const [u, o, role] of [[hr, org, "hr_manager"], [owner, agency, "agency_owner"]] as const) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, 'x')", [u, `${u}@sample.test`]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), o, u, role]);
    }
    await c.query("insert into subscription (org_id, plan, status, period_start, period_end) values ($1, 'starter', 'active', current_date, current_date + 30)", [org]);
  });
});
afterAll(async () => {
  await staff({ feature: "maintenance", enabled: null });
  await staff({ feature: "leave", enabled: null });
  await app.close();
});

test("a plan decides the features; staff can make exceptions and switch one off for everyone", async () => {
  expect((await as("/employees")).status).toBe(200); // the basics are in every plan
  const refused = await as("/leave");
  expect([refused.status, refused.body.error, refused.body.feature]).toEqual([403, "plan_feature", "leave"]);
  const me = await http.get("/me").set("Authorization", `Bearer ${await token(hr, org)}`);
  expect(me.body.workspaces.find((w: { orgId: string }) => w.orgId === org).features).toEqual([]);

  await plan("standard");
  expect((await as("/leave")).status).not.toBe(403);
  expect((await as(`/attendance?month=${month}`)).body.error).toBe("plan_feature");
  expect((await staff({ orgId: org, feature: "attendance", enabled: true })).body).toEqual({ ok: true }); // beta access for one customer
  expect((await as(`/attendance?month=${month}`)).status).toBe(200);
  expect((await staff({ orgId: org, feature: "attendance", enabled: null })).body).toEqual({ ok: true });
  expect((await as(`/attendance?month=${month}`)).body.error).toBe("plan_feature");

  await staff({ orgId: org, feature: "leave", enabled: false }); // off for this customer only
  expect((await as("/leave")).body.error).toBe("plan_feature");
  await staff({ orgId: org, feature: "leave", enabled: null });
  await staff({ feature: "leave", enabled: false }); // an emergency: off for everyone, pilots included
  expect((await as("/leave")).body.error).toBe("plan_feature");
  const pilot = await http.get(`/orgs/${orgId(s, "A")}/leave`).set("Authorization", `Bearer ${await tokenFor(s, "A", "hr_manager")}`);
  expect(pilot.body.error).toBe("plan_feature");
  await staff({ feature: "leave", enabled: null });
  expect((await as("/leave")).status).not.toBe(403);

  await withDb(OWNER_URL, (c) => c.query("update subscription set status = 'expired' where org_id = $1", [org]));
  expect((await as("/leave")).body.error).toBe("plan_feature"); // a lapsed plan keeps only the basics
  expect((await as("/employees")).status).toBe(200);
  expect((await staff({ orgId: uuidv7(), feature: "leave", enabled: true })).status).toBe(404);
  expect((await as("/platform/billing/features")).status).toBe(403); // customers cannot see the switches
});

test("maintenance: customers wait, Saqrih staff keep working", async () => {
  expect((await staff({ feature: "maintenance", enabled: true })).status).toBe(200);
  try {
    const r = await as("/employees");
    expect([r.status, r.body.error]).toEqual([503, "maintenance"]);
    expect((await http.get(`/orgs/${orgId(s, "P")}/platform/billing/features`).set("Authorization", `Bearer ${await tokenFor(s, "P", "platform_admin")}`)).status).toBe(200);
  } finally {
    await staff({ feature: "maintenance", enabled: null });
  }
  expect((await as("/employees")).status).toBe(200);
  expect((await staff({ orgId: org, feature: "maintenance", enabled: true })).status).toBe(400);
});

test("agency plans: only agency prices, and a limit on client companies", async () => {
  const b = (await as("/billing", owner, agency)).body;
  expect(b.plans.map((p: { plan: string }) => p.plan)).toEqual(["agency_small", "agency_growth", "agency_large"]);
  const go = async (p: string) => http.post(`/orgs/${agency}/billing/start`).set("Authorization", `Bearer ${await token(owner, agency)}`).send({ plan: p, cycle: "monthly" });
  expect((await go("starter")).status).toBe(404);
  expect((await go("agency_small")).status).toBe(200);
  await withDb(OWNER_URL, async (c) => {
    for (let i = 0; i < 11; i++) {
      const client = uuidv7();
      await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Client (sample)', $2)", [client, `S-${client.slice(-8)}`]);
      const add = c.query("insert into delegation (id, agency_org_id, client_org_id, scopes) values ($1, $2, $3, '{documents}')", [uuidv7(), agency, client]);
      if (i < 10) await add;
      else await expect(add).rejects.toThrow(/agency_client_limit/);
    }
  });
  expect((await as("/billing", owner, agency)).body.activeEmployees).toBe(10);
  expect((await as("/cases/board", owner, agency)).status).toBe(200); // agency plans include cases
});
