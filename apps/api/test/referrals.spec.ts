import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, loadSeed, orgId, startApp, tokenFor, user, withDb, type Seed } from "./helpers";

// M17.2: referral links, attribution, rewards after the first paid invoice, and no self-referral.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const uniq = () => Math.random().toString(36).slice(2, 10);
beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("a company's link brings in a personal sign-up and a paying customer; the reward is due after the first payment", async () => {
  const a = orgId(s, "A");
  const admin = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
  const mine = (await http.get(`/orgs/${a}/referrals`).set(admin)).body as { code: string; personalSignups: number; customers: number };
  expect(mine.code).toMatch(/^[A-Z0-9]{8}$/);
  expect((await http.get(`/orgs/${a}/referrals`).set(admin)).body.code).toBe(mine.code); // stable
  expect((await http.get(`/orgs/${a}/referrals`).set("Authorization", `Bearer ${await tokenFor(s, "A", "hr_manager")}`)).status).toBe(403);

  // A personal sign-up through the link: counted, never named.
  expect((await http.post("/signup/personal").send({ email: `r-${uniq()}@sample.test`, name: "Sample Person", ref: mine.code.toLowerCase() })).body).toEqual({ outcome: "check_email" });
  expect((await http.post("/signup/personal").send({ email: `r-${uniq()}@sample.test`, name: "Sample Person", ref: "bad" })).status).toBe(400);
  const after = (await http.get(`/orgs/${a}/referrals`).set(admin)).body;
  expect(after.personalSignups).toBe(mine.personalSignups + 1);

  // A website enquiry keeps the code; staff create the company with it.
  const p = orgId(s, "P");
  const staff = { Authorization: `Bearer ${await tokenFor(s, "P", "platform_admin")}` };
  const email = `buyer-${uniq()}@sample.test`;
  await http.post("/public/contact").send({ kind: "demo", name: "Sample Buyer", email, ref: mine.code });
  expect(((await http.get(`/orgs/${p}/platform/leads`).set(staff)).body.items as { email: string; refCode: string }[]).find((l) => l.email === email)?.refCode).toBe(mine.code);
  const name = `Sample Referred ${uniq()}`;
  const created = (await http.post(`/orgs/${p}/platform/orgs`).set(staff).send({ kind: "company", legalName: name, crNo: `R${uniq()}`, adminEmail: email, refCode: mine.code })).body;
  expect(created.referral).toBe("linked");
  expect((await http.get(`/orgs/${a}/referrals`).set(admin)).body.items).toContainEqual({ name, since: expect.any(String), status: "pending" });

  // Not due before a payment; due after the first paid invoice; given once.
  expect((await http.post(`/orgs/${p}/platform/referrals/${created.id}`).set(staff).send({ status: "rewarded" })).status).toBe(404);
  await withDb(OWNER_URL, async (c) => {
    const inv = uuidv7();
    await c.query("insert into invoice (id, org_id, number, plan, cycle, period_start, period_end, amount, due_on) values ($1, $2, $3, 'starter', 'monthly', current_date, current_date + 30, 9900, current_date + 7)", [inv, created.id, `T-${uniq()}`]);
    await c.query("update invoice set status = 'paid', paid_at = now() where id = $1", [inv]);
  });
  const list = (await http.get(`/orgs/${p}/platform/referrals`).set(staff)).body.items as { orgId: string; status: string; referrerName: string }[];
  expect(list.find((r) => r.orgId === created.id)).toMatchObject({ status: "eligible" });
  expect((await http.post(`/orgs/${p}/platform/referrals/${created.id}`).set(staff).send({ status: "rewarded" })).body).toEqual({ ok: true });
  expect((await http.post(`/orgs/${p}/platform/referrals/${created.id}`).set(staff).send({ status: "rejected" })).status).toBe(404);
  expect((await http.get(`/orgs/${a}/referrals`).set(admin)).body.items).toContainEqual({ name, since: expect.any(String), status: "rewarded" });
  expect((await http.get(`/orgs/${p}/platform/referrals`).set(admin)).status).toBe(404); // not their workspace
});

test("no referring yourself, no unknown codes, and only once", async () => {
  const a = orgId(s, "A");
  const p = orgId(s, "P");
  const admin = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
  const staff = { Authorization: `Bearer ${await tokenFor(s, "P", "platform_admin")}` };
  const code = (await http.get(`/orgs/${a}/referrals`).set(admin)).body.code as string;
  const ownEmail = await withDb(OWNER_URL, async (c) => (await c.query<{ email: string }>("select email from app_user where id = $1", [user(s, "A", "company_admin").id])).rows[0]!.email);
  const self = await http.post(`/orgs/${p}/platform/orgs`).set(staff).send({ kind: "company", legalName: `Sample Self ${uniq()}`, crNo: `S${uniq()}`, adminEmail: ownEmail, refCode: code });
  expect(self.body.referral).toBe("refused"); // its admin is already in the referring company
  const unknown = await http.post(`/orgs/${p}/platform/orgs`).set(staff).send({ kind: "company", legalName: `Sample Other ${uniq()}`, crNo: `O${uniq()}`, adminEmail: `o-${uniq()}@sample.test`, refCode: "ZZZZZZZZ" });
  expect(unknown.body.referral).toBe("refused");
  expect(await withDb(OWNER_URL, async (c) => (await c.query<{ n: number }>("select count(*)::int as n from referral_reward where org_id = any($1)", [[self.body.id, unknown.body.id]])).rows[0]!.n)).toBe(0);
  const twice = await withDb(OWNER_URL, async (c) => (await c.query<{ ok: boolean }>("select referral_attach($1, $2) as ok", [unknown.body.id, code])).rows[0]!.ok);
  expect(twice).toBe(true);
  expect(await withDb(OWNER_URL, async (c) => (await c.query<{ ok: boolean }>("select referral_attach($1, $2) as ok", [unknown.body.id, code])).rows[0]!.ok)).toBe(false); // once only
});
