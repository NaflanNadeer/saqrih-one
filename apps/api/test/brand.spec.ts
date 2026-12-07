import type { INestApplication } from "@nestjs/common";
import { runJobs } from "../src/worker/runner";
import { OWNER_URL, loadSeed, orgId, startApp, testWorkerDeps, tokenFor, user, withDb, type Seed } from "./helpers";

// M17.3: agency white-label. Its clients see its name, colour and logo; Saqrih One stays named as the provider.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
// A minimal PNG: signature, then bytes (the API checks the signature, not the picture).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("the agency sets its brand; its clients, and only they, see it", async () => {
  const d = orgId(s, "D");
  const owner = { Authorization: `Bearer ${await tokenFor(s, "D", "agency_owner")}` };
  expect((await http.put(`/orgs/${d}/brand`).set(owner).send({ displayName: "Sidra Partners", color: "#ffee00" })).body.error).toBe("low_contrast");
  expect((await http.put(`/orgs/${d}/brand`).set(owner).send({ displayName: "Sidra Partners", color: "#0B5D3B" })).body).toEqual({ ok: true });
  expect((await http.post(`/orgs/${d}/brand/logo`).set(owner).set("Content-Type", "application/pdf").send(Buffer.from("%PDF-1.4\n"))).status).toBe(415);
  expect((await http.post(`/orgs/${d}/brand/logo`).set(owner).set("Content-Type", "image/png").send(Buffer.concat([PNG, Buffer.alloc(110 * 1024)]))).status).toBe(413);
  expect((await http.post(`/orgs/${d}/brand/logo`).set(owner).set("Content-Type", "image/png").send(PNG)).body).toEqual({ ok: true });
  expect((await http.get(`/orgs/${d}/brand`).set(owner)).body).toEqual({ brand: { displayName: "Sidra Partners", color: "#0b5d3b", hasLogo: true } });

  // A client company: sees the brand and the logo. A company can't set one.
  const a = orgId(s, "A");
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${a}/agencies/${d}/brand`).set(hr)).body).toEqual({ displayName: "Sidra Partners", color: "#0b5d3b", hasLogo: true });
  const logo = await http.get(`/orgs/${a}/agencies/${d}/brand/logo`).set(hr).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on("data", (x: Buffer) => b.push(x)); res.on("end", () => cb(null, Buffer.concat(b))); });
  expect(logo.headers["content-type"]).toBe("image/png");
  expect(Buffer.compare(logo.body as Buffer, PNG)).toBe(0);
  expect((await http.put(`/orgs/${a}/brand`).set("Authorization", `Bearer ${await tokenFor(s, "A", "company_admin")}`).send({ displayName: "X", color: "#000000" })).status).toBe(403);
  // A former client still sees who handled its cases; a company that never used the agency does not.
  expect((await http.get(`/orgs/${orgId(s, "C")}/agencies/${d}/brand`).set("Authorization", `Bearer ${await tokenFor(s, "C", "hr_manager")}`)).status).toBe(200);
  const e = s.orgs.find((o) => o.key === "E");
  if (e) {
    const eUser = s.users.find((u) => u.orgKey === "E");
    if (eUser) expect((await http.get(`/orgs/${e.id}/agencies/${d}/brand`).set("Authorization", `Bearer ${await tokenFor(s, "E", eUser.roleKey)}`)).status).toBe(404);
  }
});

test("case emails to a client come in the agency's name, with Saqrih One named as the technology provider", async () => {
  const a = orgId(s, "A");
  const to = `brand-${Date.now()}@sample.test`;
  const u = user(s, "A", "auditor");
  await withDb(OWNER_URL, async (c) => {
    const m = (await c.query<{ id: string }>("insert into email_message (org_id, user_id, to_address, template, data) values ($1, $2, $3, 'case_update', $4) returning id",
      [a, u.id, to, JSON.stringify({ refNo: "C-9", event: "quote_sent", title: "Sample renewal", agencyName: "Sidra Partners" })])).rows[0]!;
    await c.query("insert into job (org_id, kind, payload, idempotency_key) values ($1, 'email.send', $2, $3)", [a, JSON.stringify({ emailId: m.id }), `email:${m.id}`]);
  });
  const deps = testWorkerDeps();
  for (let i = 0; i < 100 && !deps.email.captured.some((m) => m.to === to); i++) await runJobs(deps, new Date());
  const mail = deps.email.captured.find((m) => m.to === to)!;
  expect(mail.subject).toBe("Update on C-9 from Sidra Partners");
  expect(mail.text).toContain("Sidra Partners manages this case using Saqrih One, a technology provider. Neither is a government service.");
  await deps.db.onModuleDestroy();
});
