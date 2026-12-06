import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M16.3: employer linking. A verified company gives a one-time code; the person sees who is asking and accepts;
// either side can end it, and the personal space never becomes the employer's.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const unique = () => `l-${Math.random().toString(36).slice(2, 10)}@sample.test`;
/** Someone with their own account and personal space. */
async function person(): Promise<{ user: string; space: string; auth: { Authorization: string } }> {
  const user = uuidv7();
  await withDb(OWNER_URL, (c) => c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample Person')", [user, unique()]));
  const auth = { Authorization: `Bearer ${await token(user, null)}` };
  const space = (await http.post("/me/personal").set(auth)).body.orgId as string;
  return { user, space, auth };
}
/** A new employee of company A, without an account. */
async function newEmployee(): Promise<string> {
  const id = uuidv7();
  await withDb(OWNER_URL, (c) => c.query("insert into employee (id, org_id, staff_no, full_name, status) values ($1, $2, $3, 'Sample Worker', 'active')", [id, orgId(s, "A"), `L-${id.slice(-10)}`]));
  return id;
}

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("a code from a verified company: preview, accept, the right access only, and ending it", async () => {
  const a = orgId(s, "A");
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  const emp = await newEmployee();
  const codePath = `/orgs/${a}/employees/${emp}/link-code`;
  expect((await http.get(codePath).set(hr)).body).toEqual({ code: null, expiresAt: null });
  const made = (await http.post(codePath).set(hr)).body as { code: string; expiresAt: string };
  expect(made.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect((await http.get(codePath).set(hr)).body).toEqual(made); // HR can read it out again

  const p = await person();
  const typed = made.code.replace(/-/g, " ").toLowerCase(); // as someone might type it
  expect((await http.post("/me/employer-links/preview").set(p.auth).send({ code: typed })).body).toEqual({ company: expect.any(String), employeeName: "Sample Worker", expiresAt: made.expiresAt });
  expect((await http.post("/me/employer-links/preview").send({ code: typed })).status).toBe(401);
  expect((await http.post("/me/employer-links/preview").set(p.auth).send({ code: "short" })).body.error).toBe("invalid_code");

  expect((await http.post("/me/employer-links").set(p.auth).send({ code: made.code })).body).toEqual({ orgId: a });
  expect((await http.post("/me/employer-links").set(p.auth).send({ code: made.code })).status).toBe(404); // used once
  const linked = await withDb(OWNER_URL, async (c) => (await c.query("select e.user_id, r.key from employee e join membership m on m.org_id = e.org_id and m.user_id = e.user_id join role r on r.id = m.role_id where e.id = $1", [emp])).rows);
  expect(linked).toEqual([{ user_id: p.user, key: "employee_self" }]);

  const asWorker = { Authorization: `Bearer ${await token(p.user, a, false)}` };
  expect((await http.get(`/orgs/${a}/self`).set(asWorker)).status).toBe(200);
  expect((await http.get(`/orgs/${a}/employees`).set(asWorker)).status).toBe(403); // their own record only
  expect((await http.get(`/orgs/${p.space}/family`).set(hr)).status).toBe(404); // the employer never sees the personal space
  expect((await http.post(codePath).set(hr)).body.error).toBe("already_linked");

  expect((await http.delete(`/me/employer-links/${a}`).set(p.auth)).body).toEqual({ ok: true });
  expect((await http.delete(`/me/employer-links/${a}`).set(p.auth)).status).toBe(404);
  const after = await withDb(OWNER_URL, async (c) => (await c.query<{ user_id: string | null; members: number; space: number }>(
    `select e.user_id, (select count(*)::int from membership where org_id = $2 and user_id = $3) as members,
            (select count(*)::int from organisation where id = $4) as space from employee e where e.id = $1`, [emp, a, p.user, p.space])).rows[0]);
  expect(after).toEqual({ user_id: null, members: 0, space: 1 }); // the company keeps its record; the person keeps their space
});

test("codes are refused for leavers, unverified companies and guessing; a new code replaces the old", async () => {
  const a = orgId(s, "A");
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  const emp = await newEmployee();
  const first = (await http.post(`/orgs/${a}/employees/${emp}/link-code`).set(hr)).body.code as string;
  const second = (await http.post(`/orgs/${a}/employees/${emp}/link-code`).set(hr)).body.code as string;
  const p = await person();
  expect((await http.post("/me/employer-links/preview").set(p.auth).send({ code: first })).status).toBe(404);
  expect((await http.post("/me/employer-links/preview").set(p.auth).send({ code: second })).status).toBe(200);
  await withDb(OWNER_URL, (c) => c.query("update employee set status = 'left' where id = $1", [emp]));
  expect((await http.post("/me/employer-links").set(p.auth).send({ code: second })).status).toBe(404);
  expect((await http.post(`/orgs/${a}/employees/${emp}/link-code`).set(hr)).body.error).toBe("employee_left");

  // A company Saqrih has not verified cannot hand out codes.
  const { company, hrUser, worker } = await withDb(OWNER_URL, async (c) => {
    const ids = { company: uuidv7(), hrUser: uuidv7(), worker: uuidv7() };
    await c.query("insert into organisation (id, kind, legal_name) values ($1, 'company', 'Sample Unverified')", [ids.company]);
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample HR')", [ids.hrUser, unique()]);
    await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = 'hr_manager'), 'active')", [uuidv7(), ids.company, ids.hrUser]);
    await c.query("insert into employee (id, org_id, staff_no, full_name, status) values ($1, $2, 'U-1', 'Sample Worker', 'active')", [ids.worker, ids.company]);
    return ids;
  });
  const hrU = { Authorization: `Bearer ${await token(hrUser, company, true)}` };
  expect((await http.post(`/orgs/${company}/employees/${worker}/link-code`).set(hrU)).body.error).toBe("org_not_verified");

  // Guessing: 10 wrong codes an hour, then refused.
  const g = await person();
  for (let i = 0; i < 10; i++) expect((await http.post("/me/employer-links/preview").set(g.auth).send({ code: "0000-0000-000" + (i % 10) })).status).toBe(404);
  expect((await http.post("/me/employer-links/preview").set(g.auth).send({ code: second })).body.error).toBe("too_many_attempts");
});
