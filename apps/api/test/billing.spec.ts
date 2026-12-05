import { createHmac } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { PaymentWebhookController, PaymentWebhookSecret } from "../src/billing/billing.controller";
import { DbService } from "../src/db/db.service";
import { APP_URL, OWNER_URL, WORKER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M15.1: plans, the employee limit, renewals, grace, discounts and payments. Uses its own companies.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const org = uuidv7();
const trial = uuidv7();
const ROLE = { admin: "company_admin", hr: "hr_manager" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
const as = async (who: Who, method: "get" | "post", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const platform = async (method: "get" | "post", path: string, body?: object) => {
  const r = http[method](`/orgs/${orgId(s, "P")}/platform/billing${path}`).set("Authorization", `Bearer ${await tokenFor(s, "P", "platform_admin")}`);
  return body ? r.send(body) : r;
};
let n = 0;
const hire = (status = "active") => as("hr", "post", "/employees", { staffNo: `B-${(n += 1)}`, fullName: `Person ${n}`, status });
const tick = (day: string) => withDb(WORKER_URL, (c) => c.query("select app_billing_tick($1) as n", [day]));
const billing = async () => (await as("admin", "get", "/billing")).body;
const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    for (const [id, name] of [[org, "Billing Test (sample)"], [trial, "Trial Test (sample)"]] as const) {
      await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', $2, $3)", [id, name, `S-${id.slice(-8)}`]);
    }
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      for (const o of [org, trial]) await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), o, people[k], ROLE[k]]);
    }
  });
});
afterAll(() => app.close());

test("a pilot has no limit; a plan starts with an invoice and caps active employees", async () => {
  expect(await billing()).toMatchObject({ subscription: null, activeEmployees: 0, invoices: [] });
  expect((await as("hr", "get", "/billing")).status).toBe(403);
  for (let i = 0; i < 26; i++) expect((await hire()).status).toBe(201);
  expect((await as("admin", "post", "/billing/start", { plan: "starter", cycle: "monthly" })).body.error).toBe("over_limit");
  await withDb(OWNER_URL, (c) => c.query("update employee set status = 'inactive' where org_id = $1 and staff_no = 'B-26'", [org]));
  expect((await as("admin", "post", "/billing/start", { plan: "starter", cycle: "monthly" })).status).toBe(200);
  expect((await as("admin", "post", "/billing/start", { plan: "starter", cycle: "monthly" })).body.error).toBe("already_subscribed");
  const b = await billing();
  expect(b.subscription).toMatchObject({ plan: "starter", cycle: "monthly", status: "active", cancelAtPeriodEnd: false });
  expect(b.invoices).toMatchObject([{ number: expect.stringMatching(/^INV-20\d\d-\d{6}$/), amount: 99, total: 99, status: "open" }]);
  expect((await hire()).body.error).toBe("plan_limit");
  expect((await hire("inactive")).status).toBe(201); // only active employees count
  const pdf = await as("admin", "get", `/billing/invoices/${b.invoices[0].id}/pdf`);
  expect([pdf.status, pdf.body.subarray(0, 5).toString()]).toEqual([200, "%PDF-"]);
});

test("upgrade now, downgrade later; discount codes; renewal, grace and payment", async () => {
  expect((await as("admin", "post", "/billing/change", { plan: "standard", cycle: "monthly" })).status).toBe(200);
  expect((await hire()).status).toBe(201);
  expect((await as("admin", "post", "/billing/change", { plan: "starter", cycle: "annual" })).body.error).toBe("over_limit");
  await withDb(OWNER_URL, (c) => c.query("update employee set status = 'inactive' where org_id = $1 and staff_no = $2", [org, `B-${n}`]));
  expect((await as("admin", "post", "/billing/change", { plan: "starter", cycle: "annual" })).status).toBe(200);
  expect((await billing()).subscription).toMatchObject({ plan: "standard", nextPlan: "starter", nextCycle: "annual" });

  const code = `TEST-${org.slice(-6).toUpperCase()}`;
  expect((await platform("post", "/discounts", { code, percent: 20, validUntil: "2099-01-01", maxUses: 1 })).status).toBe(201);
  expect((await platform("post", "/discounts", { code, percent: 50, validUntil: "2099-01-01", maxUses: 1 })).body.error).toBe("code_taken");
  expect((await as("admin", "post", "/billing/discount", { code: "NOPE-NOPE" })).body.error).toBe("invalid_code");
  expect((await as("admin", "post", "/billing/discount", { code: code.toLowerCase() })).body).toEqual({ percent: 20 });
  expect((await as("admin", "post", "/billing/discount", { code })).body.error).toBe("discount_not_allowed");

  const end = (await billing()).subscription.periodEnd as string;
  await tick(addDays(end, 1));
  await tick(addDays(end, 1)); // twice: nothing more happens
  const b = await billing();
  expect(b.subscription).toMatchObject({ plan: "starter", cycle: "annual", nextPlan: null, periodStart: addDays(end, 1), status: "past_due" }); // the first invoice is now more than 14 days late
  expect(b.invoices).toHaveLength(2);
  expect(b.invoices[0]).toMatchObject({ amount: 990, discount: 198, total: 792, dueOn: addDays(end, 1) });

  expect((await hire()).body.error).toBe("subscription_inactive");
  const open = (await platform("get", "")).body.openInvoices.filter((i: { name: string }) => i.name === "Billing Test (sample)");
  expect(open).toHaveLength(2);
  for (const i of open) expect((await platform("post", `/invoices/${i.id}/paid`, { reference: "BANK-123" })).status).toBe(200);
  expect((await platform("post", `/invoices/${open[0].id}/paid`, { reference: "BANK-123" })).status).toBe(404);
  expect((await billing()).subscription.status).toBe("active");
  expect((await as("hr", "post", "/billing/cancel")).status).toBe(403);
});

test("a trial reminds a week ahead, then expires; a cancelled plan ends at the period end", async () => {
  await withDb(OWNER_URL, (c) => c.query("insert into subscription (org_id, plan, status, period_start, period_end) values ($1, 'standard', 'trialing', '2030-01-01', '2030-01-30')", [trial]));
  for (let i = 0; i < 2; i++) await tick("2030-01-23");
  const notes = await withDb(OWNER_URL, (c) => c.query("select user_id, data->>'event' as event from notification where org_id = $1 and kind = 'billing'", [trial]));
  expect(notes.rows).toEqual([{ user_id: people.admin, event: "trial_ends" }]); // once, and only to who manages billing
  await tick("2030-01-31");
  const st = await withDb(OWNER_URL, (c) => c.query("select status from subscription where org_id = $1", [trial]));
  expect(st.rows[0].status).toBe("expired");

  expect((await as("admin", "post", "/billing/cancel")).status).toBe(200);
  const end = (await billing()).subscription.periodEnd as string;
  await tick(addDays(end, 1));
  expect((await billing()).subscription).toMatchObject({ status: "cancelled" });
  expect((await as("admin", "post", "/billing/change", { plan: "starter", cycle: "monthly" })).body.error).toBe("not_active");
  expect((await as("admin", "post", "/billing/start", { plan: "starter", cycle: "monthly" })).status).toBe(200); // come back
});

test("the payment webhook: signed, fresh, once; off without a secret; companies cannot write invoices", async () => {
  expect((await http.post("/billing/webhook").send({})).status).toBe(404);
  const db = new DbService(APP_URL);
  const secret = "w".repeat(40);
  const hook = new PaymentWebhookController(db, new PaymentWebhookSecret(secret));
  const inv = (await billing()).invoices.find((i: { status: string }) => i.status === "open");
  const body = Buffer.from(JSON.stringify({ id: `evt-${org}`, type: "payment.succeeded", invoiceNumber: inv.number, amount: inv.total, reference: "GW-1" }));
  const ts = String(Math.floor(Date.now() / 1000));
  const sign = (t: string, b: Buffer) => createHmac("sha256", secret).update(`${t}.`).update(b).digest("hex");
  const call = (t: string, sig: string, b = body) => hook.webhook({ rawBody: b } as never, t, sig);
  await expect(call(ts, "0".repeat(64))).rejects.toThrow();
  await expect(call(String(Number(ts) - 600), sign(String(Number(ts) - 600), body))).rejects.toThrow(); // too old
  expect(await call(ts, sign(ts, body))).toEqual({ outcome: "paid" });
  expect(await call(ts, sign(ts, body))).toEqual({ outcome: "duplicate" });
  const wrong = Buffer.from(JSON.stringify({ id: `evt2-${org}`, type: "payment.succeeded", invoiceNumber: inv.number, amount: 1, reference: "GW-2" }));
  expect(await call(ts, sign(ts, wrong), wrong)).toEqual({ outcome: "not_open" });
  await db.onModuleDestroy();

  const sql = (q: string) => withDb(APP_URL, async (c) => {
    await c.query("begin");
    await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [people.admin, org]);
    return c.query(q);
  });
  await expect(sql("update invoice set status = 'paid'")).rejects.toThrow(/permission denied/);
  await expect(sql("update subscription set status = 'active'")).rejects.toThrow(/permission denied/);
  await expect(sql("select app_platform_invoice_paid(gen_random_uuid(), 'x')")).rejects.toThrow(/platform organisation required/);
  const other = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/billing`).set(other)).body.invoices).toEqual([]);
});
