import type { INestApplication } from "@nestjs/common";
import { OWNER_URL, loadSeed, orgId, startApp, tokenFor, withDb, type Seed } from "./helpers";

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const empOf = (org: string) => s.employees.filter((e) => e.orgKey === org);
const branchOf = (org: string) => s.branches.filter((b) => b.orgId === orgId(s, org));
const auditCount = (org: string, action: string) =>
  withDb(OWNER_URL, async (c) => (await c.query("select count(*)::int as n from audit_event where org_id = $1 and action = $2", [org, action])).rows[0].n as number);

describe("employees: tenant isolation", () => {
  test("A's HR manager gets 404 for every B employee by id, on read and on update", async () => {
    const t = await tokenFor(s, "A", "hr_manager");
    for (const e of empOf("B").slice(0, 5)) {
      expect((await http.get(`/orgs/${orgId(s, "A")}/employees/${e.id}`).set(bearer(t))).status).toBe(404);
      const p = await http.patch(`/orgs/${orgId(s, "A")}/employees/${e.id}`).set(bearer(t)).send({ version: 1, fullName: "Hijack" });
      expect(p.status).toBe(404);
    }
  });

  test("B's routes are 404 for A's admin, including the new employee, import and export routes", async () => {
    const t = await tokenFor(s, "A", "company_admin");
    const b = orgId(s, "B");
    for (const path of [`/orgs/${b}/employees`, `/orgs/${b}/branches`, `/orgs/${b}/departments`, `/orgs/${b}/exports/employees.csv`, `/orgs/${b}/employee-imports`]) {
      expect([path, (await http.get(path).set(bearer(t))).status]).toEqual([path, 404]);
    }
    expect((await http.post(`/orgs/${b}/employees`).set(bearer(t)).send({ staffNo: "X-1", fullName: "x" })).status).toBe(404);
  });

  test("the list contains only own-org employees", async () => {
    const t = await tokenFor(s, "B", "hr_manager");
    const r = await http.get(`/orgs/${orgId(s, "B")}/employees?limit=200`).set(bearer(t));
    expect(r.status).toBe(200);
    const foreign = new Set(s.employees.filter((e) => e.orgKey !== "B").map((e) => e.id));
    expect(r.body.items.length).toBeGreaterThanOrEqual(15);
    for (const e of r.body.items) expect(foreign.has(e.id)).toBe(false);
  });

  test("an employee cannot be filed under another org's branch (composite FK, reported like a missing id)", async () => {
    const t = await tokenFor(s, "A", "hr_manager");
    const r = await http
      .post(`/orgs/${orgId(s, "A")}/employees`)
      .set(bearer(t))
      .send({ staffNo: "A-XB-1", fullName: "Cross Branch (sample)", branchId: branchOf("B")[0]!.id });
    expect(r.status).toBe(400);
    expect(r.body.fields).toEqual(["branchId"]);
  });

  test("agencies have no employee access in M2, even in their own workspace", async () => {
    const t = await tokenFor(s, "D", "agency_owner");
    expect((await http.get(`/orgs/${orgId(s, "D")}/employees`).set(bearer(t))).status).toBe(403);
  });
});

describe("employees: permissions", () => {
  test.each([
    ["pro_officer", "post", 403],
    ["finance", "post", 403],
    ["auditor", "post", 403],
    ["pro_officer", "get", 200],
    ["finance", "get", 200],
  ])("%s %s /employees → %i", async (role, method, status) => {
    const t = await tokenFor(s, "A", role);
    const base = `/orgs/${orgId(s, "A")}/employees`;
    const r = method === "get" ? await http.get(base).set(bearer(t)) : await http.post(base).set(bearer(t)).send({ staffNo: `P-${role}`, fullName: "x" });
    expect(r.status).toBe(status);
  });

  test("only roles with employee.export can export; import needs employee.import", async () => {
    const a = orgId(s, "A");
    expect((await http.get(`/orgs/${a}/exports/employees.csv`).set(bearer(await tokenFor(s, "A", "pro_officer")))).status).toBe(403);
    expect((await http.get(`/orgs/${a}/exports/employees.csv`).set(bearer(await tokenFor(s, "A", "auditor")))).status).toBe(200);
    expect((await http.get(`/orgs/${a}/employee-imports`).set(bearer(await tokenFor(s, "A", "finance")))).status).toBe(403);
  });
});

describe("employees: create, read, update", () => {
  test("create → read → update with version; stale version is a 409; reads and writes are audited", async () => {
    const a = orgId(s, "A");
    const t = await tokenFor(s, "A", "hr_manager");
    const readsBefore = await auditCount(a, "employee.read");
    const c = await http
      .post(`/orgs/${a}/employees`)
      .set(bearer(t))
      .send({ staffNo: "A-9001", fullName: "Grace Testcase (sample)", nationality: "ke", joinedOn: "2024-03-01", phone: "+974 3000 1234", branchId: branchOf("A")[0]!.id });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ staffNo: "A-9001", nationality: "KE", joinedOn: "2024-03-01", phone: "+97430001234", status: "active", version: 1 });

    const g = await http.get(`/orgs/${a}/employees/${c.body.id}`).set(bearer(t));
    expect(g.status).toBe(200);
    expect(g.body.joinedOn).toBe("2024-03-01"); // a plain date, never shifted by time zone
    expect(await auditCount(a, "employee.read")).toBe(readsBefore + 1);

    const u = await http.patch(`/orgs/${a}/employees/${c.body.id}`).set(bearer(t)).send({ version: 1, jobTitle: "Foreman", status: "inactive" });
    expect(u.status).toBe(200);
    expect(u.body).toMatchObject({ jobTitle: "Foreman", status: "inactive", version: 2 });
    const stale = await http.patch(`/orgs/${a}/employees/${c.body.id}`).set(bearer(t)).send({ version: 1, jobTitle: "Lost update" });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("version_conflict");
  });

  test("duplicate staff number (case-insensitive) → 409; invalid fields → 400 with field names only", async () => {
    const a = orgId(s, "A");
    const t = await tokenFor(s, "A", "hr_manager");
    const dup = await http.post(`/orgs/${a}/employees`).set(bearer(t)).send({ staffNo: "a-1001", fullName: "Dup" });
    expect([dup.status, dup.body.error]).toEqual([409, "staff_no_taken"]);
    const bad = await http
      .post(`/orgs/${a}/employees`)
      .set(bearer(t))
      .send({ staffNo: "bad staff no!", fullName: "", nationality: "India", joinedOn: "2024-02-30", workEmail: "nope", orgId: orgId(s, "B") });
    expect(bad.status).toBe(400);
    // "_" is the unrecognised `orgId` key: nothing outside the schema can be smuggled in.
    expect(bad.body.fields.sort()).toEqual(["_", "fullName", "joinedOn", "nationality", "staffNo", "workEmail"]);
    expect(JSON.stringify(bad.body)).not.toContain("India");
  });

  test("leaving date before joining date is refused", async () => {
    const t = await tokenFor(s, "A", "hr_manager");
    const r = await http.post(`/orgs/${orgId(s, "A")}/employees`).set(bearer(t)).send({ staffNo: "A-9002", fullName: "x", joinedOn: "2024-05-01", leftOn: "2024-04-01" });
    expect(r.status).toBe(400);
  });

  test("unknown and malformed employee ids are 404, never 400 or 500", async () => {
    const t = await tokenFor(s, "A", "hr_manager");
    for (const id of ["0e3e0000-0000-7000-8000-000000009999", "nope", "' or 1=1 --"]) {
      expect((await http.get(`/orgs/${orgId(s, "A")}/employees/${encodeURIComponent(id)}`).set(bearer(t))).status).toBe(404);
    }
  });
});

describe("employees: listing", () => {
  test("keyset pagination walks every row exactly once, in staff-number order", async () => {
    const t = await tokenFor(s, "C", "hr_manager");
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const r: { status: number; body: { items: { staffNo: string }[]; next: string | null } } = await http
        .get(`/orgs/${orgId(s, "C")}/employees?limit=4${after ? `&after=${after}` : ""}`)
        .set(bearer(t));
      expect(r.status).toBe(200);
      seen.push(...r.body.items.map((e) => e.staffNo));
      after = r.body.next;
    } while (after);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...seen].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())));
    for (const e of empOf("C")) expect(seen).toContain(e.staffNo);
  });

  test("search and filters", async () => {
    const t = await tokenFor(s, "B", "hr_manager");
    const b = orgId(s, "B");
    const target = empOf("B")[3]!;
    const byNo = await http.get(`/orgs/${b}/employees?q=${encodeURIComponent(target.staffNo)}`).set(bearer(t));
    expect(byNo.body.items.map((e: { id: string }) => e.id)).toEqual([target.id]);
    const left = await http.get(`/orgs/${b}/employees?status=left`).set(bearer(t));
    expect(left.body.items.every((e: { status: string }) => e.status === "left")).toBe(true);
    expect(left.body.items.length).toBeGreaterThanOrEqual(1);
    const bad = await http.get(`/orgs/${b}/employees?limit=5000`).set(bearer(t));
    expect([bad.status, bad.body.error]).toEqual([400, "invalid_query"]);
  });
});

describe("export", () => {
  test("CSV export neutralises formula cells, is UTF-8 with BOM, and is audited", async () => {
    const a = orgId(s, "A");
    const t = await tokenFor(s, "A", "hr_manager");
    await http.post(`/orgs/${a}/employees`).set(bearer(t)).send({ staffNo: "A-EVIL", fullName: '=HYPERLINK("http://evil.test","x")', jobTitle: "@SUM(1)" });
    const before = await auditCount(a, "employee.export");
    const r = await http.get(`/orgs/${a}/exports/employees.csv`).set(bearer(t)).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => cb(null, Buffer.concat(parts).toString("utf8")));
    });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    const text = r.body as string;
    expect(text.startsWith("﻿Staff No,Full Name")).toBe(true);
    expect(text).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
    expect(text).toContain("'@SUM(1)");
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m);
    for (const e of empOf("B")) expect(text).not.toContain(e.staffNo);
    expect(await auditCount(a, "employee.export")).toBe(before + 1);
  });
});
