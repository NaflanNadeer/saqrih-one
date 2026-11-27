import type { INestApplication } from "@nestjs/common";
import { FieldCrypto } from "../src/platform/crypto";
import { OWNER_URL, TEST_MASTER_KEY, loadSeed, orgId, startApp, tokenFor, withDb, type Seed } from "./helpers";

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

const QID = "0d0c0000-0000-7000-8000-000000000001";
const PASSPORT = "0d0c0000-0000-7000-8000-000000000002";
const CR = "0d0c0000-0000-7000-8000-000000000009";

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const qToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.parse(`${qToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const emp = (org: string, i = 0) => s.employees.filter((e) => e.orgKey === org)[i]!;
const auditCount = (org: string, action: string) =>
  withDb(OWNER_URL, async (c) => (await c.query("select count(*)::int as n from audit_event where org_id = $1 and action = $2", [org, action])).rows[0].n as number);

async function createDoc(org: string, body: object, role = "hr_manager") {
  return http.post(`/orgs/${orgId(s, org)}/documents`).set(bearer(await tokenFor(s, org, role))).send(body);
}

describe("documents: numbers are encrypted, masked and revealed only with permission", () => {
  test("the plaintext number never reaches the database; reads show only the last 4", async () => {
    const r = await createDoc("A", { typeId: QID, employeeId: emp("A", 0).id, number: "28935601234", expiresOn: inDays(200), issuingAuthority: "MOI" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ typeCode: "QID", numberMasked: "•••• 1234", expiry: { status: "valid", daysLeft: 200 }, version: 1 });
    expect(JSON.stringify(r.body)).not.toContain("28935601234");
    const row = await withDb(OWNER_URL, async (c) => (await c.query("select row_to_json(d)::text as j, number_enc from document d where id = $1", [r.body.id])).rows[0]);
    expect(row.j).not.toContain("28935601234");
    expect((row.number_enc as Buffer).includes(Buffer.from("28935601234"))).toBe(false);
  });

  test("full number: PRO officer may reveal (audited); finance and auditor get 403", async () => {
    const a = orgId(s, "A");
    const d = await createDoc("A", { typeId: PASSPORT, employeeId: emp("A", 1).id, number: "n 1234567", expiresOn: inDays(400) });
    expect(d.body.numberMasked).toBe("•••• 4567");
    const before = await auditCount(a, "document.number_reveal");
    const pro = await http.get(`/orgs/${a}/documents/${d.body.id}/number`).set(bearer(await tokenFor(s, "A", "pro_officer")));
    expect(pro.body).toEqual({ number: "N 1234567" });
    expect(await auditCount(a, "document.number_reveal")).toBe(before + 1);
    for (const role of ["finance", "auditor"]) {
      const t = await tokenFor(s, "A", role);
      expect((await http.get(`/orgs/${a}/documents/${d.body.id}/number`).set(bearer(t))).status).toBe(403);
      expect((await http.get(`/orgs/${a}/documents/${d.body.id}`).set(bearer(t))).status).toBe(200); // expiry info is fine
    }
  });

  test("ciphertext is bound to its tenant and row: another org's key or another row id cannot decrypt it", async () => {
    const d = await createDoc("A", { typeId: QID, employeeId: emp("A", 2).id, number: "29160805567", expiresOn: inDays(90) });
    const enc = await withDb(OWNER_URL, async (c) => (await c.query("select number_enc from document where id = $1", [d.body.id])).rows[0].number_enc as Buffer);
    const crypto = new FieldCrypto(TEST_MASTER_KEY);
    expect(crypto.decrypt(orgId(s, "A"), "doc-number", enc, d.body.id).toString()).toBe("29160805567");
    expect(() => crypto.decrypt(orgId(s, "B"), "doc-number", enc, d.body.id)).toThrow();
    expect(() => crypto.decrypt(orgId(s, "A"), "doc-number", enc, emp("A", 2).id)).toThrow();
  });

  test("duplicate numbers of the same type are refused however they are formatted", async () => {
    await createDoc("A", { typeId: PASSPORT, employeeId: emp("A", 3).id, number: "P-778 899" });
    const dup = await createDoc("A", { typeId: PASSPORT, employeeId: emp("A", 4).id, number: "p778899" });
    expect([dup.status, dup.body.error]).toEqual([409, "duplicate_number"]);
    // Same number, different org: allowed (blind index is per tenant).
    expect((await createDoc("B", { typeId: PASSPORT, employeeId: emp("B", 0).id, number: "P778899" })).status).toBe(201);
  });
});

describe("documents: validation and isolation", () => {
  test("subject must match the type; organisation documents have no employee", async () => {
    const noEmp = await createDoc("A", { typeId: QID, expiresOn: inDays(10) });
    expect([noEmp.status, noEmp.body.fields]).toEqual([400, ["employeeId"]]);
    const orgWithEmp = await createDoc("A", { typeId: CR, employeeId: emp("A").id });
    expect([orgWithEmp.status, orgWithEmp.body.fields]).toEqual([400, ["employeeId"]]);
    const cr = await createDoc("A", { typeId: CR, number: "S-10001", expiresOn: inDays(45) }, "company_admin");
    expect(cr.status).toBe(201);
    expect(cr.body).toMatchObject({ subject: "organisation", employeeId: null });
    const contract = await createDoc("A", { typeId: "0d0c0000-0000-7000-8000-000000000008", employeeId: emp("A").id, number: "X1" });
    expect([contract.status, contract.body.fields]).toEqual([400, ["number"]]);
  });

  test("another org's employee, document or unknown type is never reachable", async () => {
    const a = orgId(s, "A");
    const t = await tokenFor(s, "A", "hr_manager");
    const crossEmp = await createDoc("A", { typeId: QID, employeeId: emp("B").id, expiresOn: inDays(10) });
    expect([crossEmp.status, crossEmp.body.fields]).toEqual([400, ["employeeId"]]);
    const unknownType = await createDoc("A", { typeId: "0d0c0000-0000-7000-8000-0000000000ff", employeeId: emp("A").id });
    expect([unknownType.status, unknownType.body.fields]).toEqual([400, ["typeId"]]);
    const bDoc = await createDoc("B", { typeId: QID, employeeId: emp("B", 1).id, number: "11111111111", expiresOn: inDays(30) });
    for (const p of [`/documents/${bDoc.body.id}`, `/documents/${bDoc.body.id}/number`, `/documents/${bDoc.body.id}/reminders`, `/documents/${bDoc.body.id}/attachments`]) {
      expect([p, (await http.get(`/orgs/${a}${p}`).set(bearer(t))).status]).toEqual([p, 404]);
    }
    expect((await http.patch(`/orgs/${a}/documents/${bDoc.body.id}`).set(bearer(t)).send({ version: 1, expiresOn: inDays(1) })).status).toBe(404);
    const list = await http.get(`/orgs/${a}/documents?limit=200`).set(bearer(t));
    expect(list.body.items.map((d: { id: string }) => d.id)).not.toContain(bDoc.body.id);
  });

  test("agencies have no document access in M3; finance cannot write", async () => {
    expect((await http.get(`/orgs/${orgId(s, "D")}/documents`).set(bearer(await tokenFor(s, "D", "agency_owner")))).status).toBe(403);
    expect((await createDoc("A", { typeId: QID, employeeId: emp("A").id }, "finance")).status).toBe(403);
  });

  test("list filters by expiry window and paginates without duplicates", async () => {
    const c = orgId(s, "C");
    const t = await tokenFor(s, "C", "hr_manager");
    const expired = await http.get(`/orgs/${c}/documents?expiry=expired&limit=200`).set(bearer(t));
    expect(expired.body.items.length).toBeGreaterThan(0);
    for (const d of expired.body.items) expect(d.expiry.status).toBe("expired");
    const due = await http.get(`/orgs/${c}/documents?expiry=due&limit=200`).set(bearer(t));
    for (const d of due.body.items) expect(d.expiry.daysLeft).toBeLessThanOrEqual(30);
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const r: { body: { items: { id: string; expiresOn: string | null }[]; next: string | null } } = await http
        .get(`/orgs/${c}/documents?limit=7${after ? `&after=${after}` : ""}`)
        .set(bearer(t));
      seen.push(...r.body.items.map((d) => d.id));
      after = r.body.next;
    } while (after);
    expect(new Set(seen).size).toBe(seen.length);
    // Seed: 15 QIDs + 5 passports + 1 CR in C; other suites may add more, so compare with the live table.
    const live = await withDb(OWNER_URL, async (cl) => (await cl.query("select count(*)::int as n from document where org_id = $1 and archived_at is null", [c])).rows[0].n as number);
    expect(live).toBeGreaterThanOrEqual(21);
    expect(seen.length).toBe(live);
  });
});

describe("reminder planning", () => {
  const reminders = async (org: string, id: string) =>
    (await http.get(`/orgs/${orgId(s, org)}/documents/${id}/reminders`).set(bearer(await tokenFor(s, org, "hr_manager")))).body.items as {
      offsetDays: number; status: string; dueOn: string; cancelReason: string | null; dueAt: string;
    }[];

  test("a new document gets one reminder per offset, at 08:00 Qatar time", async () => {
    const d = await createDoc("B", { typeId: QID, employeeId: emp("B", 2).id, expiresOn: inDays(100) });
    const r = await reminders("B", d.body.id);
    expect(r.map((x) => [x.offsetDays, x.status])).toEqual([90, 60, 30, 15, 7, 1, 0].map((o) => [o, "pending"]));
    expect(r[0]!.dueOn).toBe(inDays(10));
    expect(r[0]!.dueAt).toBe(new Date(`${inDays(10)}T08:00:00+03:00`).toISOString());
  });

  test("changing the expiry cancels obsolete reminders and plans new ones; past offsets are skipped", async () => {
    const t = await tokenFor(s, "B", "hr_manager");
    const d = await createDoc("B", { typeId: QID, employeeId: emp("B", 3).id, expiresOn: inDays(100) });
    const u = await http.patch(`/orgs/${orgId(s, "B")}/documents/${d.body.id}`).set(bearer(t)).send({ version: 1, expiresOn: inDays(40) });
    expect(u.status).toBe(200);
    const r = await reminders("B", d.body.id);
    expect(r.filter((x) => x.status === "cancelled").every((x) => x.cancelReason === "expiry_changed")).toBe(true);
    expect(r.filter((x) => x.status === "cancelled")).toHaveLength(7);
    expect(r.filter((x) => x.status === "pending").map((x) => x.offsetDays)).toEqual([30, 15, 7, 1, 0]);
    // Re-saving without a date change plans nothing new (dedupe key).
    await http.patch(`/orgs/${orgId(s, "B")}/documents/${d.body.id}`).set(bearer(t)).send({ version: 2, issuingAuthority: "MOI" });
    expect((await reminders("B", d.body.id)).length).toBe(12);
    // Stale version
    expect((await http.patch(`/orgs/${orgId(s, "B")}/documents/${d.body.id}`).set(bearer(t)).send({ version: 1, expiresOn: inDays(5) })).body.error).toBe("version_conflict");
  });

  test("an already-expired document gets a single reminder today; archiving cancels everything", async () => {
    const t = await tokenFor(s, "B", "hr_manager");
    const d = await createDoc("B", { typeId: QID, employeeId: emp("B", 4).id, expiresOn: inDays(-5) });
    expect(d.body.expiry).toEqual({ status: "expired", daysLeft: -5 });
    expect((await reminders("B", d.body.id)).map((x) => [x.offsetDays, x.dueOn, x.status])).toEqual([[-5, qToday(), "pending"]]);
    const arch = await http.patch(`/orgs/${orgId(s, "B")}/documents/${d.body.id}`).set(bearer(t)).send({ version: 1, archived: true });
    expect(arch.body.archived).toBe(true);
    expect((await reminders("B", d.body.id)).map((x) => [x.status, x.cancelReason])).toEqual([["cancelled", "archived"]]);
    expect((await http.patch(`/orgs/${orgId(s, "B")}/documents/${d.body.id}`).set(bearer(t)).send({ version: 2, expiresOn: inDays(9) })).body.error).toBe("archived");
  });

  test("document types: built-in list is visible to every company", async () => {
    const r = await http.get(`/orgs/${orgId(s, "C")}/document-types`).set(bearer(await tokenFor(s, "C", "auditor")));
    expect(r.body.items.map((x: { code: string }) => x.code)).toEqual(expect.arrayContaining(["QID", "PASSPORT", "CR", "TRADE_LICENCE"]));
    expect(r.body.items).toHaveLength(14);
  });
});
