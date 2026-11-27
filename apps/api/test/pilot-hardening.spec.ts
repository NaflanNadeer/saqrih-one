import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { runJobs } from "../src/worker/runner";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M5 pilot hardening: required documents and reports, calendar, case-event notifications, platform
// verification, break-glass support access, and the encrypted backup/restore drill.
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let deps: ReturnType<typeof testWorkerDeps>;
let A: string, B: string, D: string, P: string;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  deps = testWorkerDeps();
  [A, B, D, P] = ["A", "B", "D", "P"].map((k) => orgId(s, k)) as [string, string, string, string];
});
afterAll(async () => {
  await deps.db.onModuleDestroy();
  await app.close();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const qToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.parse(`${qToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const db = <T>(sql: string, p: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, p)).rows as T[]);
const QID = "0d0c0000-0000-7000-8000-000000000001";
const PASSPORT = "0d0c0000-0000-7000-8000-000000000002";
const CR = "0d0c0000-0000-7000-8000-000000000009";
const staff = (i: number) => s.users.find((u) => u.orgKey === "P" && u.index === i)!;
async function drain() {
  for (;;) {
    const r = await runJobs(deps, new Date());
    if (r.done + r.retry + r.dead === 0) return;
  }
}

describe("required documents and compliance reports", () => {
  const emp: Record<string, string> = {};
  let t = "";

  beforeAll(async () => {
    t = await tokenFor(s, "A", "hr_manager");
    for (const [k, status] of [["m5a", "active"], ["m5b", "active"], ["m5c", "left"]] as const) {
      const r = await http.post(`/orgs/${A}/employees`).set(bearer(t)).send({ staffNo: `A-${k.toUpperCase()}`, fullName: `Report ${k} (sample)`, status, ...(status === "left" ? { leftOn: inDays(-30), joinedOn: inDays(-400) } : {}) });
      expect(r.status).toBe(201);
      emp[k] = r.body.id;
    }
    const doc = (employeeId: string, typeId: string, expiresOn: string) => http.post(`/orgs/${A}/documents`).set(bearer(t)).send({ typeId, employeeId, expiresOn });
    // m5a: an expired QID that has since been renewed (a newer record exists).
    await doc(emp.m5a!, QID, inDays(-10));
    await doc(emp.m5a!, QID, inDays(300));
    // m5b: an expired QID only, and a passport expiring in 7 days.
    await doc(emp.m5b!, QID, inDays(-5));
    await doc(emp.m5b!, PASSPORT, inDays(7));
    // m5c has left: their expired QID must not count.
    await doc(emp.m5c!, QID, inDays(-40));
  });

  test("requirements: none by default; HR adds them; duplicates, unknown types and other roles are refused", async () => {
    expect((await http.get(`/orgs/${A}/document-requirements`).set(bearer(t))).body.items).toEqual([]);
    const p = await http.post(`/orgs/${A}/document-requirements`).set(bearer(t)).send({ typeId: PASSPORT });
    expect([p.status, p.body.typeCode, p.body.active]).toEqual([201, "PASSPORT", true]);
    expect((await http.post(`/orgs/${A}/document-requirements`).set(bearer(t)).send({ typeId: CR })).status).toBe(201);
    expect((await http.post(`/orgs/${A}/document-requirements`).set(bearer(t)).send({ typeId: PASSPORT })).body.error).toBe("already_required");
    expect((await http.post(`/orgs/${A}/document-requirements`).set(bearer(t)).send({ typeId: "0d0c0000-0000-7000-8000-0000000000ff" })).body.fields).toEqual(["typeId"]);
    expect((await http.post(`/orgs/${A}/document-requirements`).set(bearer(await tokenFor(s, "A", "pro_officer"))).send({ typeId: QID })).status).toBe(403);
  });

  test("overdue: judged on the latest record; renewed and departed employees are not overdue", async () => {
    const r = await http.get(`/orgs/${A}/reports/overdue`).set(bearer(t));
    expect(r.status).toBe(200);
    const mine = r.body.items.filter((i: { employeeId: string }) => Object.values(emp).includes(i.employeeId));
    expect(mine).toEqual([expect.objectContaining({ employeeId: emp.m5b, typeCode: "QID", daysLeft: -5, staffNo: "A-M5B" })]);
    for (const i of r.body.items) expect(i.daysLeft).toBeLessThan(0);
  });

  test("expiring honours the window", async () => {
    const ids = async (days: number) =>
      (await http.get(`/orgs/${A}/reports/expiring?withinDays=${days}`).set(bearer(t))).body.items
        .filter((i: { employeeId: string }) => i.employeeId === emp.m5b)
        .map((i: { typeCode: string }) => i.typeCode);
    expect(await ids(10)).toEqual(["PASSPORT"]);
    expect(await ids(5)).toEqual([]);
  });

  test("missing lists active employees without a required document; switching the rule off clears them", async () => {
    const missing = async () => (await http.get(`/orgs/${A}/reports/missing`).set(bearer(t))).body.items as { employeeId: string | null; typeCode: string }[];
    const m = await missing();
    expect(m.some((i) => i.employeeId === emp.m5a && i.typeCode === "PASSPORT")).toBe(true);
    expect(m.some((i) => i.employeeId === emp.m5b)).toBe(false); // has a passport
    expect(m.some((i) => i.employeeId === emp.m5c)).toBe(false); // left
    expect(m.some((i) => i.typeCode === "CR")).toBe(false); // A has a CR on file
    const seededWithPassport = s.employees.filter((e) => e.orgKey === "A")[0]!.id; // every 3rd seeded employee has one
    expect(m.some((i) => i.employeeId === seededWithPassport)).toBe(false);
    const req = (await http.get(`/orgs/${A}/document-requirements`).set(bearer(t))).body.items.find((x: { typeCode: string }) => x.typeCode === "PASSPORT");
    expect((await http.patch(`/orgs/${A}/document-requirements/${req.id}`).set(bearer(t)).send({ active: false })).body.active).toBe(false);
    expect((await missing()).filter((i) => i.typeCode === "PASSPORT")).toEqual([]);
  });

  test("CSV export is formula-safe, named by report and day, and audited as an export", async () => {
    const r = await http.get(`/orgs/${A}/reports/overdue?format=csv`).set(bearer(await tokenFor(s, "A", "finance"))).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => cb(null, Buffer.concat(parts).toString("utf8")));
    });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    expect(r.headers["content-disposition"]).toBe(`attachment; filename="overdue-documents-${qToday()}.csv"`);
    expect(r.body as string).toMatch(/^\uFEFFDocument type,Subject,Staff No,Employee,Expires On,Days Left\r\n/);
    expect(r.body as string).toContain("A-M5B");
    expect(r.body as string).toContain("'-5"); // negative numbers start with "-": neutralised
    expect(await db("select 1 from audit_event where org_id = $1 and action = 'report.export' and resource_id = 'overdue'", [A])).not.toHaveLength(0);
  });

  test("calendar shows expiries and open case due dates in the window; long ranges are refused", async () => {
    const cs = await http.post(`/orgs/${A}/cases`).set(bearer(t)).send({ title: "CR renewal", serviceType: "cr_renewal", dueOn: inDays(5) });
    const r = await http.get(`/orgs/${A}/calendar?from=${qToday()}&to=${inDays(30)}`).set(bearer(t));
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: inDays(7), kind: "document_expiry", employeeName: "Report m5b (sample)" }),
      expect.objectContaining({ date: inDays(5), kind: "case_due", caseId: cs.body.id }),
    ]));
    const dates = r.body.items.map((i: { date: string }) => i.date);
    expect(dates).toEqual([...dates].sort());
    expect((await http.get(`/orgs/${A}/calendar?from=${qToday()}&to=${inDays(120)}`).set(bearer(t))).body.error).toBe("invalid_query");
  });
});

describe("case-event notifications reach the other party, and only shared events do", () => {
  test("agency opens a case and sends a quote → client is notified; client approves → agency is notified", async () => {
    const tD = await token(user(s, "D", "agency_officer", 2).id, D);
    const cs = await http.post(`/orgs/${D}/cases`).set(bearer(tD)).send({ title: "QID renewal for notify test", serviceType: "qid_renewal", clientOrgId: A });
    expect(cs.status).toBe(201);
    await http.post(`/orgs/${D}/cases/${cs.body.id}/comments`).set(bearer(tD)).send({ body: "INTERNAL-ONLY-NOTE", visibility: "internal" });
    const q = await http.post(`/orgs/${D}/cases/${cs.body.id}/quotes`).set(bearer(tD)).send({ agencyFee: 90, governmentFee: 10 });
    await drain();

    const notes = await db<{ org_id: string; user_id: string; event: string }>(
      "select n.org_id, n.user_id, n.data->>'event' as event from notification n where n.kind = 'case.update' and n.data->>'caseId' = $1",
      [cs.body.id],
    );
    const inA = notes.filter((n) => n.org_id === A);
    const holders = async (perm: string) =>
      new Set((await db<{ user_id: string }>("select m.user_id from membership m join role_permission rp on rp.role_id = m.role_id and rp.permission = $2 where m.org_id = $1 and m.status = 'active'", [A, perm])).map((r) => r.user_id));
    const writers = await holders("case.write");
    const approvers = await holders("case.approve");
    expect(new Set(inA.filter((n) => n.event === "created").map((n) => n.user_id))).toEqual(writers);
    expect(new Set(inA.filter((n) => n.event === "quote_sent").map((n) => n.user_id))).toEqual(approvers);
    expect(inA.some((n) => n.event === "comment")).toBe(false); // the internal note notified nobody

    const fin = await tokenFor(s, "A", "finance");
    expect((await http.post(`/orgs/${A}/cases/${cs.body.id}/quotes/${q.body.id}/decision`).set(bearer(fin)).send({ decision: "approved" })).status).toBe(200);
    await drain();
    const inD = await db<{ user_id: string }>("select user_id from notification where org_id = $1 and data->>'caseId' = $2 and data->>'event' = 'quote_approved'", [D, cs.body.id]);
    expect(inD.length).toBe(4); // agency owner + 3 officers hold case.write

    const emails = await db<{ status: string; template: string }>("select status, template from email_message where case_event_id in (select id from case_event where case_id = $1)", [cs.body.id]);
    expect(emails.length).toBe(inA.length + inD.length);
    expect(new Set(emails.map((e) => `${e.template}/${e.status}`))).toEqual(new Set(["case_update/captured"]));
    for (const m of deps.email.captured) expect(m.text).not.toContain("INTERNAL-ONLY-NOTE");
  });

  test("an agency whose delegation has ended is not notified", async () => {
    const tD = await token(user(s, "D", "agency_officer", 2).id, D);
    const cs = await http.post(`/orgs/${D}/cases`).set(bearer(tD)).send({ title: "Ends before notify", serviceType: "other", clientOrgId: A });
    const dA = (await db<{ id: string }>("select id from delegation where agency_org_id = $1 and client_org_id = $2 and revoked_at is null", [D, A]))[0]!.id;
    await db("update delegation set expires_at = now() - interval '1 minute' where id = $1", [dA]);
    try {
      await http.post(`/orgs/${A}/cases/${cs.body.id}/comments`).set(bearer(await tokenFor(s, "A", "hr_manager"))).send({ body: "Are you still on this?" });
      await drain();
      expect(await db("select 1 from notification where org_id = $1 and data->>'caseId' = $2", [D, cs.body.id])).toEqual([]);
    } finally {
      await db("update delegation set expires_at = null where id = $1", [dA]);
    }
  });
});

describe("platform verification", () => {
  test("Saqrih staff list organisations; customers cannot use platform routes", async () => {
    const tP = await token(staff(0).id, P);
    const r = await http.get(`/orgs/${P}/platform/orgs?verified=true`).set(bearer(tP));
    expect(r.status).toBe(200);
    expect(r.body.items.map((o: { id: string }) => o.id)).toEqual(expect.arrayContaining([A, B, D]));
    expect(Object.keys(r.body.items[0]).sort()).toEqual(["crNo", "createdAt", "id", "kind", "legalName", "verified"]);
    expect((await http.get(`/orgs/${A}/platform/orgs`).set(bearer(await tokenFor(s, "A", "company_admin")))).status).toBe(403);
    expect((await http.get(`/orgs/${P}/platform/orgs`).set(bearer(await tokenFor(s, "A", "company_admin")))).status).toBe(404);
    expect((await http.get(`/orgs/${P}/platform/orgs`).set(bearer(await token(staff(1).id, P)))).status).toBe(403); // support staff
  });

  test("withdrawing an agency's verification stops its delegated access at once; restoring it brings access back", async () => {
    const tP = await token(staff(0).id, P);
    const tD = await token(user(s, "D", "agency_officer", 2).id, D);
    expect((await http.get(`/orgs/${D}/clients/${A}/documents`).set(bearer(tD))).status).toBe(200);
    expect((await http.post(`/orgs/${P}/platform/orgs/${D}/verify`).set(bearer(tP)).send({ verified: false })).body).toEqual({ id: D, verified: false });
    try {
      expect((await http.get(`/orgs/${D}/clients/${A}/documents`).set(bearer(tD))).status).toBe(404);
      // Both sides' lists say the delegation is no longer active (M5 review fix).
      const clients = (await http.get(`/orgs/${D}/clients`).set(bearer(tD))).body.items as { active: boolean }[];
      expect(clients.length).toBeGreaterThan(0);
      expect(clients.every((x) => x.active === false)).toBe(true);
      const granted = (await http.get(`/orgs/${A}/delegations`).set(bearer(await tokenFor(s, "A", "company_admin")))).body.items as { agencyOrgId: string; active: boolean; revokedAt: string | null }[];
      expect(granted.filter((x) => x.agencyOrgId === D && x.revokedAt === null).every((x) => x.active === false)).toBe(true);
    } finally {
      expect((await http.post(`/orgs/${P}/platform/orgs/${D}/verify`).set(bearer(tP)).send({ verified: true })).status).toBe(200);
    }
    expect((await http.get(`/orgs/${D}/clients/${A}/documents`).set(bearer(tD))).status).toBe(200);
    expect(await db("select 1 from audit_event where org_id = $1 and action = 'platform.org_unverify'", [D])).toHaveLength(1);
  });
});

describe("break-glass support access", () => {
  let grant = "";
  const tSupport = () => token(staff(1).id, P);

  test("request → nothing visible until the customer's admin approves → 60 minutes, read-only, in the customer's audit log", async () => {
    const req = await http.post(`/orgs/${P}/support-access`).set(bearer(await tSupport())).send({ targetOrgId: B, ticketRef: "SUP-1042", reason: "Customer reports a missing employee record" });
    expect([req.status, req.body.status, req.body.active]).toEqual([201, "requested", false]);
    grant = req.body.id;
    expect((await http.get(`/orgs/${P}/support-access/${grant}/employees`).set(bearer(await tSupport()))).status).toBe(404);

    expect((await http.get(`/orgs/${B}/support-requests`).set(bearer(await tokenFor(s, "B", "hr_manager")))).status).toBe(403);
    const admin = await tokenFor(s, "B", "company_admin");
    expect((await http.get(`/orgs/${B}/support-requests`).set(bearer(admin))).body.items.map((x: { ticketRef: string }) => x.ticketRef)).toContain("SUP-1042");
    const ok = await http.post(`/orgs/${B}/support-requests/${grant}/approve`).set(bearer(admin));
    expect([ok.body.status, ok.body.active]).toEqual(["approved", true]);
    const minutes = (Date.parse(ok.body.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(59);
    expect(minutes).toBeLessThanOrEqual(60);

    const emps = await http.get(`/orgs/${P}/support-access/${grant}/employees`).set(bearer(await tSupport()));
    expect(emps.status).toBe(200);
    expect(emps.body.items.length).toBeGreaterThanOrEqual(15);
    expect(Object.keys(emps.body.items[0]).sort()).toEqual(["fullName", "id", "jobTitle", "nationality", "staffNo", "status"]);
    const docs = await http.get(`/orgs/${P}/support-access/${grant}/documents`).set(bearer(await tSupport()));
    for (const d of docs.body.items) expect(d.numberMasked === null || d.numberMasked.startsWith("•••• ")).toBe(true);
    expect(await db("select 1 from audit_event where org_id = $1 and action = 'support.employee_list' and resource_id = $2", [B, grant])).toHaveLength(1);
    // Another staff member cannot use someone else's grant.
    expect((await http.get(`/orgs/${P}/support-access/${grant}/employees`).set(bearer(await token(staff(0).id, P)))).status).toBe(404);
  });

  test("RLS: a support session reads only employees and documents, and cannot write even outside a read-only transaction", async () => {
    const asSupport = (sql: string) =>
      withDb(APP_URL, async (c) => {
        await c.query("begin");
        await c.query("select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.delegation_id', $3, true)", [B, staff(1).id, grant]);
        try {
          return (await c.query(sql)).rows as { n?: number }[];
        } finally {
          await c.query("rollback");
        }
      });
    expect((await asSupport("select count(*)::int as n from employee"))[0]!.n).toBeGreaterThan(0);
    for (const t of ["membership", "audit_event", "import_batch", "notification", "email_message", "job", "service_case", "delegation"]) {
      // The support user's own platform membership is theirs, not the customer's.
      const own = t === "membership" ? ` where user_id <> '${staff(1).id}'` : "";
      expect([t, (await asSupport(`select count(*)::int as n from ${t}${own}`))[0]!.n]).toEqual([t, 0]);
    }
    expect(await asSupport("update employee set full_name = 'changed by support' returning 1")).toEqual([]);
    await expect(asSupport(`insert into branch (id, org_id, name) values ('0b4a0000-0000-7000-8000-00000000f5f5', '${B}', 'Support branch')`)).rejects.toThrow(/row-level security/);
  });

  test("the customer can revoke at once; an expired grant is closed too", async () => {
    const admin = await tokenFor(s, "B", "company_admin");
    expect((await http.post(`/orgs/${B}/support-requests/${grant}/revoke`).set(bearer(admin))).body.status).toBe("revoked");
    expect((await http.get(`/orgs/${P}/support-access/${grant}/employees`).set(bearer(await tSupport()))).status).toBe(404);
    expect((await http.post(`/orgs/${B}/support-requests/${grant}/approve`).set(bearer(admin))).body.error).toBe("invalid_state");

    const second = await http.post(`/orgs/${P}/support-access`).set(bearer(await tSupport())).send({ targetOrgId: B, ticketRef: "SUP-1043", reason: "Follow-up on the same ticket" });
    await http.post(`/orgs/${B}/support-requests/${second.body.id}/approve`).set(bearer(admin));
    await db("update support_access set expires_at = now() - interval '1 second' where id = $1", [second.body.id]);
    expect((await http.get(`/orgs/${P}/support-access/${second.body.id}/documents`).set(bearer(await tSupport()))).status).toBe(404);

    const third = await http.post(`/orgs/${P}/support-access`).set(bearer(await tSupport())).send({ targetOrgId: B, ticketRef: "SUP-1044", reason: "Customer declined this one" });
    expect((await http.post(`/orgs/${B}/support-requests/${third.body.id}/deny`).set(bearer(admin))).body.status).toBe("denied");
    // Customers cannot request access to anyone; requests to the platform itself are refused.
    expect((await http.post(`/orgs/${B}/support-access`).set(bearer(admin)).send({ targetOrgId: A, ticketRef: "X-1", reason: "should not be possible" })).status).toBe(403);
    expect((await http.post(`/orgs/${P}/support-access`).set(bearer(await tSupport())).send({ targetOrgId: P, ticketRef: "SUP-1", reason: "self access attempt" })).status).toBe(404);
  });
});

describe("encrypted backup and restore drill", () => {
  const pgBin = process.env.PG_BIN ?? "";
  const pgDump = join(pgBin, process.platform === "win32" ? "pg_dump.exe" : "pg_dump");
  const available = spawnSync(pgBin ? pgDump : "pg_dump", ["--version"]).status === 0;
  const run = available || process.env.CI ? test : test.skip;
  if (!available && !process.env.CI) process.stdout.write("backup drill skipped: pg_dump not found (set PG_BIN)\n");

  const dir = join(tmpdir(), "saqrih-test-backups");
  const env = {
    ...process.env,
    DB_NAME: "saqrih_test",
    BACKUP_DIR: dir,
    BACKUP_KEY: Buffer.from("test-only-backup-key-32-bytes!!!").toString("base64"),
  } as NodeJS.ProcessEnv;
  delete env.DATABASE_OWNER_URL;
  const script = join(__dirname, "..", "..", "..", "scripts", "backup-drill.mjs");

  run(
    "back up, encrypt, restore into a scratch database, and verify every table, the migrations and the audit chain",
    () => {
      const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
      const report = JSON.parse(r.stdout);
      expect(report).toMatchObject({ ok: true, plaintextInFile: false, mismatches: [], migrationsMatch: true, auditChainOk: true });
      expect(report.tables).toBeGreaterThanOrEqual(25);
      expect(r.status).toBe(0);
      // The file is ciphertext; a tampered copy or the wrong key never restores.
      const file = report.file as string;
      expect(readFileSync(file).includes(Buffer.from("PGDMP"))).toBe(false);
      const tampered = join(dir, "tampered.dump.enc");
      const bytes = readFileSync(file);
      bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 0xff, bytes.length - 1);
      writeFileSync(tampered, bytes);
      const bad = spawnSync(process.execPath, [script, "--restore", tampered], { env, encoding: "utf8" });
      expect([bad.status, JSON.parse(bad.stdout).error]).toEqual([1, "decrypt_failed"]);
      const wrongKey = spawnSync(process.execPath, [script, "--restore", file], { env: { ...env, BACKUP_KEY: Buffer.from("another-key-that-is-32-bytes!!!!").toString("base64") }, encoding: "utf8" });
      expect(JSON.parse(wrongKey.stdout).error).toBe("decrypt_failed");
      // No scratch database is left behind.
      expect(existsSync(dir) && readdirSync(dir).some((f) => f.endsWith(".sha256"))).toBe(true);
    },
    240_000,
  );

  run("no restore scratch database is left behind", async () => {
    expect(await db("select datname from pg_database where datname like 'saqrih_test_restore_%'")).toEqual([]);
  });
});
