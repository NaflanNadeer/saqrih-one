import type { INestApplication } from "@nestjs/common";
import { OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// Regression tests for defects found when reviewing M4 (see docs/milestones/M5.md).
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

// A second agency, so these tests never disturb the seeded delegations other suites rely on.
const AGENCY = "0d5ec000-0000-7000-8000-000000000001";
const AGENT = "0e5ec000-0000-7000-8000-000000000001";

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, verified_at) values ($1, 'agency', 'Second PRO Desk (sample)', now())", [AGENCY]);
    await c.query("insert into app_user (id, email, display_name) values ($1, 'second.agent@sample.test', 'Second Agent (sample)')", [AGENT]);
    await c.query(
      "insert into membership (id, org_id, user_id, role_id, status) select '0a15ec00-0000-7000-8000-000000000001', $1, $2, id, 'active' from role where key = 'agency_officer' and org_id is null",
      [AGENCY, AGENT],
    );
  });
});
afterAll(() => app.close());

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const db = <T>(sql: string, p: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, p)).rows as T[]);

describe("case list pagination never skips cases created in the same millisecond", () => {
  test("three cases with created_at differing only in microseconds are all returned, one per page", async () => {
    const a = orgId(s, "A");
    const t = await tokenFor(s, "A", "pro_officer");
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await http.post(`/orgs/${a}/cases`).set(bearer(t)).send({ title: `Same-ms ${i}`, serviceType: "other" })).body.id);
    // Same millisecond, different microseconds: a millisecond timestamp cursor skipped the middle one.
    await db("update service_case set created_at = '2026-01-01 00:00:00.123100+00'::timestamptz + (array_position($1::uuid[], id) * interval '100 microseconds') where id = any($1)", [ids]);
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const r: { body: { items: { id: string }[]; next: string | null } } = await http.get(`/orgs/${a}/cases?limit=1${after ? `&after=${after}` : ""}`).set(bearer(t));
      seen.push(...r.body.items.map((x) => x.id));
      after = r.body.next;
    } while (after);
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of ids) expect(seen).toContain(id);
  });
});

describe("an agency's open cases are never orphaned when its delegation ends", () => {
  const B = () => orgId(s, "B");
  let delegationId = "";

  async function openCaseWithQuote() {
    const tAgent = await token(AGENT, AGENCY);
    const cs = await http.post(`/orgs/${AGENCY}/cases`).set(bearer(tAgent)).send({ title: "Visa renewal", serviceType: "visa", clientOrgId: B() });
    expect(cs.status).toBe(201);
    const q = await http.post(`/orgs/${AGENCY}/cases/${cs.body.id}/quotes`).set(bearer(tAgent)).send({ agencyFee: 100, governmentFee: 50 });
    expect(q.status).toBe(201);
    return { caseId: cs.body.id as string, quoteId: q.body.id as string };
  }

  test("grant", async () => {
    const r = await http.post(`/orgs/${B()}/delegations`).set(bearer(await tokenFor(s, "B", "company_admin"))).send({ agencyOrgId: AGENCY, scopes: ["renewals"] });
    expect(r.status).toBe(201);
    delegationId = r.body.id;
  });

  test("after expiry, the client may cancel the agency's case, and nothing else", async () => {
    const { caseId } = await openCaseWithQuote();
    const tB = await tokenFor(s, "B", "hr_manager");
    // While the delegation is active, the client cannot cancel.
    expect((await http.post(`/orgs/${B()}/cases/${caseId}/status`).set(bearer(tB)).send({ version: 1, status: "cancelled" })).body.error).toBe("not_handler");
    await db("update delegation set expires_at = now() - interval '1 minute' where id = $1", [delegationId]);
    try {
      expect((await http.post(`/orgs/${B()}/cases/${caseId}/status`).set(bearer(tB)).send({ version: 1, status: "in_progress" })).body.error).toBe("not_handler");
      const r = await http.post(`/orgs/${B()}/cases/${caseId}/status`).set(bearer(tB)).send({ version: 1, status: "cancelled", note: "Agency no longer engaged" });
      expect([r.status, r.body.status]).toEqual([200, "cancelled"]);
      expect(r.body.closedAt).not.toBeNull();
    } finally {
      await db("update delegation set expires_at = null where id = $1", [delegationId]);
    }
  });

  test("revocation cancels the agency's open cases, withdraws open quotes, and says why on the timeline", async () => {
    const { caseId, quoteId } = await openCaseWithQuote();
    const tAdmin = await tokenFor(s, "B", "company_admin");
    expect((await http.post(`/orgs/${B()}/delegations/${delegationId}/revoke`).set(bearer(tAdmin))).status).toBe(200);
    const detail = await http.get(`/orgs/${B()}/cases/${caseId}`).set(bearer(tAdmin));
    expect(detail.body.status).toBe("cancelled");
    expect(detail.body.quotes.map((q: { status: string }) => q.status)).toEqual(["withdrawn"]);
    expect(detail.body.events.at(-1)).toMatchObject({ kind: "status", visibility: "shared", payload: { to: "cancelled", reason: "delegation_revoked" } });
    // Other agencies' cases for B (the seeded agency D) are untouched.
    const others = await db<{ n: number }>("select count(*)::int as n from service_case where org_id = $1 and agency_org_id <> $2 and status = 'cancelled' and closed_at > now() - interval '1 minute'", [B(), AGENCY]);
    expect(others[0]!.n).toBe(0);
    // A decision on a closed case is refused.
    const fin = await tokenFor(s, "B", "finance");
    expect((await http.post(`/orgs/${B()}/cases/${caseId}/quotes/${quoteId}/decision`).set(bearer(fin)).send({ decision: "approved" })).body.error).toBe("case_closed");
  });
});
