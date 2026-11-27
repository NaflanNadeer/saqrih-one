import type { INestApplication } from "@nestjs/common";
import { loadSeed, orgId, startApp, token, user, type Seed } from "./helpers";

// Acceptance: a seeded user of Company A gets 404 on every Company B resource across all endpoints,
// including guessed UUIDs, and cannot reach a workspace by editing the path.
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const orgRoutes = (id: string) =>
  [
    ["get", `/orgs/${id}`],
    ["get", `/orgs/${id}/members`],
    ["post", `/orgs/${id}/members`],
  ] as const;

async function call(method: "get" | "post", path: string, bearer: string) {
  const r = method === "get" ? http.get(path) : http.post(path).send({ email: "x@sample.test", roleKey: "hr_manager" });
  return r.set("Authorization", `Bearer ${bearer}`);
}

describe("cross-tenant isolation", () => {
  test("A's admin, A workspace selected, gets 404 on every B route", async () => {
    const t = await token(user(s, "A", "company_admin").id, orgId(s, "A"));
    for (const [m, p] of orgRoutes(orgId(s, "B"))) {
      const r = await call(m, p, t);
      expect([p, r.status, r.body.error]).toEqual([p, 404, "not_found"]);
    }
  });

  test("A's admin with a token that claims B's workspace still gets 404 (no membership)", async () => {
    const t = await token(user(s, "A", "company_admin").id, orgId(s, "B"));
    for (const [m, p] of orgRoutes(orgId(s, "B"))) expect((await call(m, p, t)).status).toBe(404);
  });

  test("guessed, random and malformed org ids are 404, never 400 or 500", async () => {
    const t = await token(user(s, "A", "company_admin").id, orgId(s, "A"));
    const guesses = [
      orgId(s, "C"),
      orgId(s, "D"),
      orgId(s, "P"),
      "0a000000-0000-7000-8000-000000000999",
      "00000000-0000-0000-0000-000000000000",
      "not-a-uuid",
      "' or 1=1 --",
    ];
    for (const g of guesses) {
      for (const [m, p] of orgRoutes(encodeURIComponent(g))) expect([p, (await call(m, p, t)).status]).toEqual([p, 404]);
    }
  });

  test("own workspace works and lists only own org's members", async () => {
    const t = await token(user(s, "A", "company_admin").id, orgId(s, "A"));
    const org = await http.get(`/orgs/${orgId(s, "A")}`).set("Authorization", `Bearer ${t}`);
    expect(org.status).toBe(200);
    expect(org.body.id).toBe(orgId(s, "A"));
    const members = await http.get(`/orgs/${orgId(s, "A")}/members`).set("Authorization", `Bearer ${t}`);
    expect(members.status).toBe(200);
    const expected = s.memberships.filter((m) => m.orgId === orgId(s, "A")).map((m) => m.id).sort();
    const got = (members.body.items as { id: string }[]).map((m) => m.id);
    // Every returned id belongs to A; invites created by other tests may add rows, all still A's.
    for (const id of expected) expect(got).toContain(id);
    const bIds = new Set(s.memberships.filter((m) => m.orgId !== orgId(s, "A")).map((m) => m.id));
    for (const id of got) expect(bIds.has(id) && !expected.includes(id)).toBe(false);
  });

  test("a multi-workspace user must switch workspace; the path alone is not enough", async () => {
    const tA = await token(s.multi.id, orgId(s, "A"));
    const tD = await token(s.multi.id, orgId(s, "D"));
    expect((await http.get(`/orgs/${orgId(s, "A")}/members`).set("Authorization", `Bearer ${tA}`)).status).toBe(200);
    expect((await http.get(`/orgs/${orgId(s, "A")}`).set("Authorization", `Bearer ${tD}`)).status).toBe(404);
    expect((await http.get(`/orgs/${orgId(s, "D")}`).set("Authorization", `Bearer ${tD}`)).status).toBe(200);
  });

  test("an agency with an active delegation to A still cannot read A through the org routes in M1", async () => {
    const t = await token(s.agencyOwner.id, orgId(s, "D"));
    for (const [m, p] of orgRoutes(orgId(s, "A"))) expect((await call(m, p, t)).status).toBe(404);
  });

  test("a suspended membership is treated as no membership", async () => {
    const suspended = user(s, "B", "hr_manager", 3); // index 11 in B is the suspended one
    expect(suspended.index).toBe(11);
    const t = await token(suspended.id, orgId(s, "B"));
    expect((await http.get(`/orgs/${orgId(s, "B")}`).set("Authorization", `Bearer ${t}`)).status).toBe(404);
  });

  test("/me lists only the caller's own active workspaces", async () => {
    const t = await token(s.multi.id, orgId(s, "D"));
    const r = await http.get("/me").set("Authorization", `Bearer ${t}`);
    expect(r.status).toBe(200);
    expect((r.body.workspaces as { orgId: string }[]).map((w) => w.orgId).sort()).toEqual([orgId(s, "A"), orgId(s, "D")].sort());
  });
});
