import type { INestApplication } from "@nestjs/common";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M4: agency delegation and renewal cases. Seed: agency D has an active delegation from A (renewals,
// documents), an active one from B (renewals only) and a revoked one from C. The tests below grant C
// a new delegation, run a full case through it, then revoke it.
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let A: string, B: string, C: string, D: string;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  [A, B, C, D] = ["A", "B", "C", "D"].map((k) => orgId(s, k)) as [string, string, string, string];
});
afterAll(() => app.close());

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const qToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.parse(`${qToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const db = <T>(sql: string, p: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, p)).rows as T[]);
const officer = () => user(s, "D", "agency_officer", 1); // not the multi-workspace user
const tOfficer = () => token(officer().id, D);

/** Runs SQL as the app role in a DELEGATED session (agency user acting on a client). */
async function delegated<T>(client: string, delegationId: string, sql: string) {
  return withDb(APP_URL, async (c) => {
    await c.query("begin");
    await c.query("select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.delegation_id', $3, true)", [client, officer().id, delegationId]);
    try {
      return (await c.query(sql)).rows as T[];
    } finally {
      await c.query("rollback");
    }
  });
}

let delegationC = "";
let caseId = "";
const qidOfC = () => s.documents.find((d) => d.orgId === C && d.typeId === "0d0c0000-0000-7000-8000-000000000001")!;

describe("1. delegation management (company side)", () => {
  test("a company lists its delegations, with the agency's name", async () => {
    const r = await http.get(`/orgs/${C}/delegations`).set(bearer(await tokenFor(s, "C", "company_admin")));
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([expect.objectContaining({ agencyOrgId: D, agencyName: "Sidra PRO Services (sample)", active: false })]);
  });

  test("only verified agencies can be delegated to; scopes are validated; one active delegation per agency", async () => {
    const t = await tokenFor(s, "C", "company_admin");
    const post = (body: object) => http.post(`/orgs/${C}/delegations`).set(bearer(t)).send(body);
    expect((await post({ agencyOrgId: B, scopes: ["renewals"] })).body.error).toBe("not_an_agency");
    expect((await post({ agencyOrgId: "0d000000-0000-7000-8000-0000000000ff", scopes: ["renewals"] })).body.error).toBe("not_an_agency");
    expect((await post({ agencyOrgId: D, scopes: [] })).status).toBe(400);
    expect((await post({ agencyOrgId: D, scopes: ["renewals", "renewals"] })).status).toBe(400);
    expect((await post({ agencyOrgId: D, scopes: ["everything"] })).status).toBe(400);
    expect((await post({ agencyOrgId: D, scopes: ["renewals"], expiresAt: "2020-01-01T00:00:00Z" })).body.fields).toEqual(["expiresAt"]);
    const ok = await post({ agencyOrgId: D, scopes: ["employee.basic", "documents", "renewals"] });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ clientOrgId: C, agencyOrgId: D, active: true, scopes: ["employee.basic", "documents", "renewals"] });
    delegationC = ok.body.id;
    expect((await post({ agencyOrgId: D, scopes: ["renewals"] })).body.error).toBe("already_delegated");
    const audit = await db("select 1 from audit_event where org_id = $1 and action = 'delegation.grant' and resource_id = $2", [C, delegationC]);
    expect(audit).toHaveLength(1);
  });

  test("only company admins manage delegations; agencies cannot grant themselves access", async () => {
    expect((await http.get(`/orgs/${C}/delegations`).set(bearer(await tokenFor(s, "C", "hr_manager")))).status).toBe(403);
    const r = await http.post(`/orgs/${D}/delegations`).set(bearer(await tokenFor(s, "D", "agency_owner"))).send({ agencyOrgId: D, scopes: ["renewals"] });
    expect(r.status).toBe(403);
  });
});

describe("2. agency access is limited to active delegations and their scopes", () => {
  test("the agency lists exactly its active clients", async () => {
    const r = await http.get(`/orgs/${D}/clients`).set(bearer(await tOfficer()));
    expect(r.status).toBe(200);
    expect(r.body.items.map((d: { clientOrgId: string }) => d.clientOrgId).sort()).toEqual([A, B, C].sort());
    expect(r.body.items.every((d: { active: boolean }) => d.active)).toBe(true);
  });

  test("employee.basic gives names and job titles only, and the read lands in the client's audit log", async () => {
    const r = await http.get(`/orgs/${D}/clients/${C}/employees?limit=200`).set(bearer(await tOfficer()));
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThanOrEqual(15);
    expect(Object.keys(r.body.items[0]).sort()).toEqual(["fullName", "id", "jobTitle", "nationality", "staffNo", "status"]);
    for (const e of r.body.items) expect(e.id).not.toBeUndefined();
    const foreign = new Set(s.employees.filter((e) => e.orgKey !== "C").map((e) => e.id));
    for (const e of r.body.items) expect(foreign.has(e.id)).toBe(false);
    const audit = await db<{ actor_user_id: string }>("select actor_user_id from audit_event where org_id = $1 and action = 'client.employee_list'", [C]);
    expect(audit.map((a) => a.actor_user_id)).toContain(officer().id);
  });

  test("a missing scope is 403; documents with renewals-only show no employee names", async () => {
    const t = await tOfficer();
    expect((await http.get(`/orgs/${D}/clients/${B}/employees`).set(bearer(t))).body.error).toBe("scope_not_granted");
    const docs = await http.get(`/orgs/${D}/clients/${B}/documents?limit=200`).set(bearer(t));
    expect(docs.status).toBe(200);
    expect(docs.body.items.length).toBeGreaterThan(0);
    for (const d of docs.body.items) {
      expect(d.employeeName).toBeNull(); // employee.basic not granted by B
      expect(d.numberMasked === null || d.numberMasked.startsWith("•••• ")).toBe(true);
    }
  });

  test("no delegation at all is 404 and audited; the org routes of a client stay closed", async () => {
    const t = await tOfficer();
    const P = orgId(s, "P");
    expect((await http.get(`/orgs/${D}/clients/${P}/employees`).set(bearer(t))).status).toBe(404);
    expect((await http.get(`/orgs/${D}/clients/not-a-uuid/documents`).set(bearer(t))).status).toBe(404);
    expect(await db("select 1 from audit_event where org_id = $1 and action = 'client.access' and outcome = 'denied' and resource_id = $2", [D, P])).not.toHaveLength(0);
    expect((await http.get(`/orgs/${C}/employees`).set(bearer(t))).status).toBe(404);
    expect((await http.get(`/orgs/${C}/employees`).set(bearer(await token(officer().id, C)))).status).toBe(404);
  });
});

describe("3. a renewal case run by the agency, seen by the client", () => {
  test("the agency opens a case for its client with a checklist; refs are per handler", async () => {
    const doc = qidOfC();
    const r = await http
      .post(`/orgs/${D}/cases`)
      .set(bearer(await tOfficer()))
      .send({
        title: "QID renewal", serviceType: "qid_renewal", clientOrgId: C, documentId: doc.id, employeeId: doc.employeeId,
        dueOn: inDays(14), assigneeUserId: officer().id, checklist: ["Collect passport copy", "Pay government fee"],
      });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ clientOrgId: C, agencyOrgId: D, status: "new", refNo: expect.stringMatching(/^CASE-\d{4}-\d{4}$/) });
    caseId = r.body.id;
    // A company's own cases and an agency's cases number independently.
    const own = await http.post(`/orgs/${A}/cases`).set(bearer(await tokenFor(s, "A", "pro_officer"))).send({ title: "Trade licence", serviceType: "trade_licence_renewal" });
    expect(own.status).toBe(201);
    expect(own.body).toMatchObject({ clientOrgId: A, agencyOrgId: null });
  });

  test("invalid opens: missing client, assignee from another org, client without delegation", async () => {
    const t = await tOfficer();
    expect((await http.post(`/orgs/${D}/cases`).set(bearer(t)).send({ title: "x", serviceType: "other" })).body.fields).toEqual(["clientOrgId"]);
    expect((await http.post(`/orgs/${D}/cases`).set(bearer(t)).send({ title: "x", serviceType: "other", clientOrgId: C, assigneeUserId: user(s, "C", "hr_manager").id })).body.fields).toEqual(["assigneeUserId"]);
    expect((await http.post(`/orgs/${D}/cases`).set(bearer(t)).send({ title: "x", serviceType: "other", clientOrgId: orgId(s, "P") })).status).toBe(404);
    expect((await http.post(`/orgs/${C}/cases`).set(bearer(await tokenFor(s, "C", "pro_officer"))).send({ title: "x", serviceType: "other", clientOrgId: A })).body.fields).toEqual(["clientOrgId"]);
  });

  test("internal notes stay with their author's organisation; the client's comments are always shared", async () => {
    const tD = await tOfficer();
    const tC = await tokenFor(s, "C", "hr_manager");
    await http.post(`/orgs/${D}/cases/${caseId}/comments`).set(bearer(tD)).send({ body: "Agency-only: client slow to respond", visibility: "internal" });
    await http.post(`/orgs/${D}/cases/${caseId}/comments`).set(bearer(tD)).send({ body: "Please upload the passport copy" });
    await http.post(`/orgs/${C}/cases/${caseId}/comments`).set(bearer(tC)).send({ body: "Uploading today", visibility: "internal" });
    const bodies = (r: { body: { events: { kind: string; payload: { body?: string } }[] } }) => r.body.events.filter((e) => e.kind === "comment").map((e) => e.payload.body);
    const asClient = await http.get(`/orgs/${C}/cases/${caseId}`).set(bearer(tC));
    expect(bodies(asClient)).toEqual(["Please upload the passport copy", "Uploading today"]);
    const asAgency = await http.get(`/orgs/${D}/cases/${caseId}`).set(bearer(tD));
    expect(bodies(asAgency)).toEqual(["Agency-only: client slow to respond", "Please upload the passport copy", "Uploading today"]);
    expect(asClient.body.checklist.map((i: { label: string }) => i.label)).toEqual(["Collect passport copy", "Pay government fee"]);
  });

  test("only the handler moves the case; transitions are enforced; another company never sees it", async () => {
    const tC = await tokenFor(s, "C", "company_admin");
    expect((await http.post(`/orgs/${C}/cases/${caseId}/status`).set(bearer(tC)).send({ version: 1, status: "in_progress" })).body.error).toBe("not_handler");
    const item = (await http.get(`/orgs/${C}/cases/${caseId}`).set(bearer(tC))).body.checklist[0].id;
    expect((await http.post(`/orgs/${C}/cases/${caseId}/checklist/${item}`).set(bearer(tC)).send({ done: true })).body.error).toBe("not_handler");
    expect((await http.post(`/orgs/${D}/cases/${caseId}/checklist/${item}`).set(bearer(await tOfficer())).send({ done: true })).status).toBe(200);
    const bad = await http.post(`/orgs/${D}/cases/${caseId}/status`).set(bearer(await tOfficer())).send({ version: 1, status: "completed" });
    expect([bad.status, bad.body.error]).toEqual([400, "invalid_transition"]);
    const tA = await tokenFor(s, "A", "company_admin");
    expect((await http.get(`/orgs/${A}/cases/${caseId}`).set(bearer(tA))).status).toBe(404);
    expect((await http.get(`/orgs/${A}/cases?limit=200`).set(bearer(tA))).body.items.map((x: { id: string }) => x.id)).not.toContain(caseId);
  });

  test("quotes: agency and government fees separate; a new quote withdraws the open one; the client approves once", async () => {
    const tD = await tOfficer();
    const q1 = await http.post(`/orgs/${D}/cases/${caseId}/quotes`).set(bearer(tD)).send({ agencyFee: 150, governmentFee: 200.5 });
    expect(q1.body).toMatchObject({ agencyFee: 150, governmentFee: 200.5, total: 350.5, currency: "QAR", status: "sent" });
    const q2 = await http.post(`/orgs/${D}/cases/${caseId}/quotes`).set(bearer(tD)).send({ agencyFee: 120, governmentFee: 200.5, note: "Discount" });
    const fin = await tokenFor(s, "C", "finance");
    expect((await http.post(`/orgs/${C}/cases/${caseId}/quotes/${q1.body.id}/decision`).set(bearer(fin)).send({ decision: "approved" })).body.error).toBe("quote_not_open");
    const ok = await http.post(`/orgs/${C}/cases/${caseId}/quotes/${q2.body.id}/decision`).set(bearer(fin)).send({ decision: "approved" });
    expect(ok.body.status).toBe("approved");
    expect((await http.post(`/orgs/${C}/cases/${caseId}/quotes/${q2.body.id}/decision`).set(bearer(fin)).send({ decision: "rejected" })).body.error).toBe("quote_not_open");
    expect((await http.post(`/orgs/${D}/cases/${caseId}/quotes/${q2.body.id}/decision`).set(bearer(tD)).send({ decision: "approved" })).status).toBe(403);
    expect((await http.post(`/orgs/${C}/cases/${caseId}/quotes`).set(bearer(await tokenFor(s, "C", "hr_manager"))).send({ agencyFee: 1, governmentFee: 1 })).body.error).toBe("not_handler");
    const detail = await http.get(`/orgs/${C}/cases/${caseId}`).set(bearer(fin));
    expect(detail.body.quotes.map((q: { status: string }) => q.status)).toEqual(["withdrawn", "approved"]);
    expect(await db("select 1 from audit_event where action = 'case.quote_approve' and resource_id = $1 and org_id = any($2)", [q2.body.id, [C, D]])).toHaveLength(2);
  });

  test("completing the renewal records the new expiry in the client's document and re-plans its reminders", async () => {
    const tD = await tOfficer();
    let v = (await http.get(`/orgs/${D}/cases/${caseId}`).set(bearer(tD))).body.version as number;
    for (const status of ["in_progress", "submitted"]) {
      const r = await http.post(`/orgs/${D}/cases/${caseId}/status`).set(bearer(tD)).send({ version: v, status });
      expect([status, r.status]).toEqual([status, 200]);
      v = r.body.version;
    }
    const newExpiry = inDays(365);
    const done = await http.post(`/orgs/${D}/cases/${caseId}/status`).set(bearer(tD)).send({ version: v, status: "completed", newExpiresOn: newExpiry, note: "Renewed" });
    expect(done.status).toBe(200);
    expect(done.body.closedAt).not.toBeNull();
    const doc = (await db<{ d: string; version: number }>("select expires_on::text as d, version from document where id = $1", [qidOfC().id]))[0]!;
    expect(doc.d).toBe(newExpiry);
    const pending = await db<{ expires_on: string }>("select expires_on::text from reminder where document_id = $1 and status = 'pending'", [qidOfC().id]);
    expect(pending.length).toBe(7);
    expect(new Set(pending.map((p) => p.expires_on))).toEqual(new Set([newExpiry]));
    const board = await http.get(`/orgs/${D}/cases/board`).set(bearer(tD));
    expect(board.body.columns.map((c: { status: string }) => c.status)).toEqual(["new", "awaiting_documents", "in_progress", "submitted", "completed", "cancelled"]);
    expect(board.body.columns.find((c: { status: string }) => c.status === "completed").items.map((x: { id: string }) => x.id)).toContain(caseId);
  });
});

describe("4. revocation takes effect on the next request", () => {
  test("after the company revokes, the agency loses client data and the client's cases at once; the company keeps them", async () => {
    const tD = await tOfficer();
    const open = await http.post(`/orgs/${D}/cases`).set(bearer(tD)).send({ title: "Passport renewal", serviceType: "passport_renewal", clientOrgId: C });
    expect(open.status).toBe(201);
    expect((await http.get(`/orgs/${D}/clients/${C}/employees`).set(bearer(tD))).status).toBe(200);
    expect((await http.get(`/orgs/${D}/cases/${open.body.id}`).set(bearer(tD))).status).toBe(200);

    const rv = await http.post(`/orgs/${C}/delegations/${delegationC}/revoke`).set(bearer(await tokenFor(s, "C", "company_admin")));
    expect([rv.status, rv.body.active]).toEqual([200, false]);

    // Same token, next requests.
    expect((await http.get(`/orgs/${D}/clients/${C}/employees`).set(bearer(tD))).status).toBe(404);
    expect((await http.get(`/orgs/${D}/clients/${C}/documents`).set(bearer(tD))).status).toBe(404);
    expect((await http.get(`/orgs/${D}/cases/${open.body.id}`).set(bearer(tD))).status).toBe(404);
    expect((await http.get(`/orgs/${D}/cases/${caseId}`).set(bearer(tD))).status).toBe(404);
    expect((await http.post(`/orgs/${D}/cases/${open.body.id}/status`).set(bearer(tD)).send({ version: 1, status: "in_progress" })).status).toBe(404);
    expect((await http.post(`/orgs/${D}/cases/${open.body.id}/comments`).set(bearer(tD)).send({ body: "still here?" })).status).toBe(404);
    expect((await http.post(`/orgs/${D}/cases`).set(bearer(tD)).send({ title: "x", serviceType: "other", clientOrgId: C })).status).toBe(404);
    const list = await http.get(`/orgs/${D}/cases?limit=200`).set(bearer(tD));
    expect(list.body.items.filter((x: { clientOrgId: string }) => x.clientOrgId === C)).toEqual([]);
    expect((await http.get(`/orgs/${D}/clients`).set(bearer(tD))).body.items.map((x: { clientOrgId: string }) => x.clientOrgId)).not.toContain(C);

    // The client still has the full history of cases about it.
    const tC = await tokenFor(s, "C", "hr_manager");
    const mine = await http.get(`/orgs/${C}/cases?limit=200`).set(bearer(tC));
    expect(mine.body.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([caseId, open.body.id]));
    expect((await http.post(`/orgs/${C}/delegations/${delegationC}/revoke`).set(bearer(await tokenFor(s, "C", "company_admin")))).body.error).toBe("already_revoked");
  });

  test("RLS alone enforces revocation: a delegated session with the revoked delegation sees nothing", async () => {
    for (const t of ["employee", "document", "reminder", "branch"]) {
      expect([t, (await delegated(C, delegationC, `select 1 from ${t}`)).length]).toEqual([t, 0]);
    }
  });

  test("an expired delegation works like a revoked one", async () => {
    const dA = (await db<{ id: string }>("select id from delegation where agency_org_id = $1 and client_org_id = $2 and revoked_at is null", [D, A]))[0]!.id;
    const tD = await tOfficer();
    expect((await http.get(`/orgs/${D}/clients/${A}/documents`).set(bearer(tD))).status).toBe(200);
    await db("update delegation set expires_at = now() - interval '1 minute' where id = $1", [dA]);
    try {
      expect((await http.get(`/orgs/${D}/clients/${A}/documents`).set(bearer(tD))).status).toBe(404);
      expect(await delegated(A, dA, "select 1 from document")).toEqual([]);
    } finally {
      await db("update delegation set expires_at = null where id = $1", [dA]);
    }
  });
});

describe("5. a delegated session sees only the granted scopes, even with no WHERE clause", () => {
  test("renewals-only (B): documents yes; employees, files, members, audit, imports, notifications, jobs, delegations no", async () => {
    const dB = (await db<{ id: string }>("select id from delegation where agency_org_id = $1 and client_org_id = $2 and revoked_at is null", [D, B]))[0]!.id;
    expect((await delegated(B, dB, "select 1 from document")).length).toBeGreaterThan(0);
    for (const t of ["employee", "branch", "attachment", "membership", "audit_event", "import_batch", "notification", "email_message", "job", "delegation", "app_user"]) {
      const rows = await delegated<{ n: number }>(B, dB, `select count(*)::int as n from ${t}${t === "app_user" ? ` where id <> '${officer().id}'` : ""}${t === "membership" ? ` where user_id <> '${officer().id}'` : ""}`);
      expect([t, rows[0]!.n]).toEqual([t, 0]);
    }
  });

  test("a delegation id cannot be reused against a different client", async () => {
    const dB = (await db<{ id: string }>("select id from delegation where agency_org_id = $1 and client_org_id = $2 and revoked_at is null", [D, B]))[0]!.id;
    expect(await delegated(A, dB, "select 1 from document")).toEqual([]);
  });
});
