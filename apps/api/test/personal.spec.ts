import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, WORKER_URL, inDays, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M16.1: free personal spaces. Anyone signs up; inside, the people of one family and their documents; private from
// employers, agencies and Saqrih staff.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const QID = "0d0c0000-0000-7000-8000-000000000001";
const unique = () => `p-${Math.random().toString(36).slice(2, 10)}@sample.test`;
const signup = (email: string, name = "Sample Person") => http.post("/signup/personal").send({ email, name });
/** The emailed person signs in for the first time: their invitation becomes their membership. */
async function join(email: string): Promise<{ org: string; user: string }> {
  const user = uuidv7();
  return withDb(OWNER_URL, async (c) => {
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample Person')", [user, email]);
    const r = await c.query<{ org_id: string }>("update membership set user_id = $1, status = 'active', invited_email = null where invited_email = $2 returning org_id", [user, email]);
    return { org: r.rows[0]!.org_id, user };
  });
}

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("sign-up: the same answer every time, one space per address, nothing for someone who already has an account", async () => {
  const email = unique();
  expect((await signup(email)).body).toEqual({ outcome: "check_email" });
  expect((await signup(email.toUpperCase())).body).toEqual({ outcome: "check_email" });
  const rows = await withDb(OWNER_URL, async (c) => (await c.query(
    "select o.kind, o.legal_name, r.key, (select count(*)::int from job j where j.org_id = o.id and j.kind = 'member.invite') as jobs from membership m join organisation o on o.id = m.org_id join role r on r.id = m.role_id where m.invited_email = $1", [email])).rows);
  expect(rows).toEqual([{ kind: "personal", legal_name: "Sample Person", key: "personal_owner", jobs: 1 }]); // the second call in the same hour sends nothing more

  const existing = await withDb(OWNER_URL, async (c) => (await c.query<{ email: string }>("select email from app_user limit 1")).rows[0]!.email);
  expect((await signup(existing)).body).toEqual({ outcome: "check_email" });
  expect((await withDb(OWNER_URL, (c) => c.query("select 1 from membership where invited_email = $1", [existing]))).rowCount).toBe(0);
  expect((await signup("not-an-email")).status).toBe(400);
  expect((await http.post("/signup/personal").send({ email: unique(), name: "x", orgId: uuidv7() })).status).toBe(400);
});

test("a family: people, their documents and the next expiry; removing someone needs their documents gone first", async () => {
  const email = unique();
  await signup(email);
  const { org, user } = await join(email);
  const me = { Authorization: `Bearer ${await token(user, org, false)}` }; // no two-step verification needed for a personal space
  const add = (body: object) => http.post(`/orgs/${org}/family`).set(me).send(body);
  expect((await http.get(`/orgs/${org}/family`).set(me)).body).toEqual({ items: [] });
  const self = (await add({ fullName: "Sample Person", relationship: "self", nationality: "in" })).body.id as string;
  expect((await add({ fullName: "Another Self", relationship: "self" })).body.error).toBe("self_exists");
  const child = (await add({ fullName: "Sample Child", relationship: "child" })).body.id as string;
  expect((await add({ fullName: "Someone", relationship: "boss" })).status).toBe(400);

  const doc = await http.post(`/orgs/${org}/documents`).set(me).send({ typeId: QID, employeeId: self, expiresOn: inDays(40) });
  expect(doc.status).toBe(201);
  const list = (await http.get(`/orgs/${org}/family`).set(me)).body.items;
  expect(list).toEqual([
    { id: self, fullName: "Sample Person", relationship: "self", nationality: "IN", documents: 1, nextExpiry: { type: expect.any(String), expiresOn: inDays(40), documentId: doc.body.id } },
    { id: child, fullName: "Sample Child", relationship: "child", nationality: null, documents: 0, nextExpiry: null },
  ]);
  expect((await http.delete(`/orgs/${org}/family/${self}`).set(me)).body.error).toBe("has_documents");
  expect((await http.delete(`/orgs/${org}/family/${child}`).set(me)).body).toEqual({ ok: true });
  expect((await http.delete(`/orgs/${org}/family/${child}`).set(me)).status).toBe(404);

  // Only their own records: no company features, no members, no payroll.
  for (const p of ["/members", "/payrolls", "/leave", "/billing"]) expect([p, (await http.get(`/orgs/${org}${p}`).set(me)).status]).toEqual([p, 403]);
  // Companies keep employees, not families; and nobody else reads this family.
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.post(`/orgs/${orgId(s, "A")}/family`).set(hr).send({ fullName: "X", relationship: "self" })).body.error).toBe("not_personal");
  expect((await http.get(`/orgs/${org}/family`).set(hr)).status).toBe(404); // not even told it exists
  const staff = await http.get(`/orgs/${orgId(s, "P")}/platform/orgs`).set("Authorization", `Bearer ${await tokenFor(s, "P", "platform_admin")}`);
  expect(staff.body.items.some((o: { id: string }) => o.id === org)).toBe(false);
});

test("someone already signed in opens their own space once; at most 20 people; unfinished sign-ups are removed", async () => {
  // A fresh person who already has an account (a seed user here would change what other suites see).
  const hrUser = uuidv7();
  await withDb(OWNER_URL, (c) => c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample Person')", [hrUser, unique()]));
  const open = async () => (await http.post("/me/personal").set("Authorization", `Bearer ${await token(hrUser, null)}`)).body.orgId as string;
  const first = await open();
  expect(await open()).toBe(first);
  const me = await http.get("/me").set("Authorization", `Bearer ${await token(hrUser, first)}`);
  expect(me.body.workspaces.find((w: { orgId: string }) => w.orgId === first)).toMatchObject({ kind: "personal", role: "personal_owner" });
  expect((await http.post("/me/personal")).status).toBe(401);

  const auth = { Authorization: `Bearer ${await token(hrUser, first)}` };
  for (let i = 0; i < 20; i++) expect((await http.post(`/orgs/${first}/family`).set(auth).send({ fullName: `Person ${i}`, relationship: "other" })).status).toBe(201);
  expect((await http.post(`/orgs/${first}/family`).set(auth).send({ fullName: "One more", relationship: "other" })).body.error).toBe("people_limit");

  const stale = unique();
  await signup(stale);
  await withDb(OWNER_URL, (c) => c.query("update organisation set created_at = now() - interval '15 days' where id = (select org_id from membership where invited_email = $1)", [stale]));
  expect((await withDb(WORKER_URL, (c) => c.query<{ n: number }>("select app_personal_cleanup() as n"))).rows[0]!.n).toBeGreaterThanOrEqual(1);
  expect((await withDb(OWNER_URL, (c) => c.query("select 1 from membership where invited_email = $1", [stale]))).rowCount).toBe(0);
  expect((await withDb(OWNER_URL, (c) => c.query("select 1 from organisation where id = $1", [first]))).rowCount).toBe(1); // a joined space stays
});

test("M16.2: the owner takes a full copy, then deletes the space for good; nobody else can do either", async () => {
  const email = unique();
  await signup(email);
  const { org, user } = await join(email);
  const me = { Authorization: `Bearer ${await token(user, org, false)}` };
  const self = (await http.post(`/orgs/${org}/family`).set(me).send({ fullName: "Sample Person", relationship: "self" })).body.id as string;
  const doc = await http.post(`/orgs/${org}/documents`).set(me).send({ typeId: QID, employeeId: self, number: "28435600001", expiresOn: inDays(90) });
  expect(doc.status).toBe(201);

  const copy = await http.get(`/orgs/${org}/personal/export`).set(me);
  expect(copy.status).toBe(200);
  expect(copy.body).toMatchObject({
    format: "saqrih-one-personal-export/1",
    space: { name: "Sample Person" },
    people: [{ fullName: "Sample Person", relationship: "self", documents: [{ number: "28435600001", expiresOn: inDays(90), archived: false, files: [] }] }],
    otherDocuments: [],
  });

  // Companies and their staff: neither.
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/personal/export`).set(hr)).status).toBe(403);
  expect((await http.delete(`/orgs/${orgId(s, "A")}/personal`).set(hr).send({ confirm: true })).status).toBe(403);
  expect((await http.get(`/orgs/${org}/personal/export`).set(hr)).status).toBe(404);

  expect((await http.delete(`/orgs/${org}/personal`).set(me).send({})).status).toBe(400); // must say so
  expect((await http.delete(`/orgs/${org}/personal`).set(me).send({ confirm: true })).body).toEqual({ ok: true });
  const left = await withDb(OWNER_URL, async (c) => (await c.query<{ orgs: number; docs: number; users: number; audit: number }>(
    `select (select count(*)::int from organisation where id = $1) as orgs, (select count(*)::int from document where org_id = $1) as docs,
            (select count(*)::int from app_user where id = $2) as users,
            (select count(*)::int from audit_event where org_id = $1 and action = 'personal.delete') as audit`, [org, user])).rows[0]);
  expect(left).toEqual({ orgs: 0, docs: 0, users: 0, audit: 1 }); // nothing else used the account, so it went too
  expect((await http.get(`/orgs/${org}/family`).set(me)).status).toBeGreaterThanOrEqual(401);
});

test("M16.2: deleting a personal space keeps an account that belongs to an employer too", async () => {
  // Someone who also works for a company (a throwaway one, so no other suite sees the change).
  const userId = uuidv7();
  await withDb(OWNER_URL, async (c) => {
    const company = uuidv7();
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample Person')", [userId, unique()]);
    await c.query("insert into organisation (id, kind, legal_name) values ($1, 'company', 'Sample Trading')", [company]);
    await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = 'hr_manager'), 'active')", [uuidv7(), company, userId]);
  });
  const org = (await http.post("/me/personal").set("Authorization", `Bearer ${await token(userId, null)}`)).body.orgId as string;
  expect((await http.delete(`/orgs/${org}/personal`).set("Authorization", `Bearer ${await token(userId, org, false)}`).send({ confirm: true })).body).toEqual({ ok: true });
  expect((await withDb(OWNER_URL, (c) => c.query("select 1 from app_user where id = $1", [userId]))).rowCount).toBe(1);
  expect((await withDb(OWNER_URL, (c) => c.query("select 1 from organisation where id = $1", [org]))).rowCount).toBe(0);
});
