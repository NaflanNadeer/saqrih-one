import type { INestApplication } from "@nestjs/common";
import { loadSeed, orgId, startApp, tokenFor, type Seed } from "./helpers";

// M17.1: the public website's prices and contact form, and Saqrih staff following up.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("prices come from billing's own table, for anyone", async () => {
  const r = await http.get("/public/plans");
  expect(r.status).toBe(200);
  expect(r.body.items).toContainEqual({ plan: "starter", kind: "company", employees: 25, monthly: 9900, annual: 99000 });
  expect(r.body.items.filter((p: { kind: string }) => p.kind === "agency")).toHaveLength(3);
});

test("a demo request reaches Saqrih staff only; one address cannot flood the list", async () => {
  const email = `lead-${Math.random().toString(36).slice(2, 10)}@sample.test`;
  const send = (body: object) => http.post("/public/contact").send({ kind: "demo", name: "Sample Buyer", email, ...body });
  expect((await send({ company: "Sample Trading", employees: 40, message: "A demo, please", lang: "ar" })).body).toEqual({ ok: true });
  expect((await send({ orgId: "x" })).status).toBe(400);
  expect((await http.post("/public/contact").send({ kind: "spam", name: "x", email })).status).toBe(400);

  const p = orgId(s, "P");
  const staff = { Authorization: `Bearer ${await tokenFor(s, "P", "platform_admin")}` };
  const open = (await http.get(`/orgs/${p}/platform/leads`).set(staff)).body.items as { id: string; email: string; company: string; employees: number; lang: string }[];
  const mine = open.find((l) => l.email === email)!;
  expect(mine).toMatchObject({ company: "Sample Trading", employees: 40, lang: "ar" });
  expect((await http.get(`/orgs/${orgId(s, "A")}/platform/leads`).set("Authorization", `Bearer ${await tokenFor(s, "A", "company_admin")}`)).status).toBe(403);

  expect((await http.post(`/orgs/${p}/platform/leads/${mine.id}/handled`).set(staff)).body).toEqual({ ok: true });
  expect((await http.post(`/orgs/${p}/platform/leads/${mine.id}/handled`).set(staff)).status).toBe(404);
  expect(((await http.get(`/orgs/${p}/platform/leads`).set(staff)).body.items as { id: string }[]).some((l) => l.id === mine.id)).toBe(false);
  expect(((await http.get(`/orgs/${p}/platform/leads?all=true`).set(staff)).body.items as { id: string }[]).some((l) => l.id === mine.id)).toBe(true);

  for (let i = 0; i < 4; i++) await send({ kind: "contact" });
  expect((await send({})).body.error).toBe("busy"); // a sixth in a day
});
