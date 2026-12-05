import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb } from "./helpers";

// M12.4: HR tells everyone in the company something and sees who confirmed reading it. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
const org = uuidv7();
const ROLE = { hr: "hr_manager", pro: "pro_officer", worker: "employee_self", gone: "employee_self" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
const as = async (who: Who, method: "get" | "post", path = "", body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const list = async (who: Who) => (await as(who, "get", "/announcements")).body.items;
let id = "";

beforeAll(async () => {
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Announcements Test (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), $5)",
        [uuidv7(), org, people[k], ROLE[k], k === "gone" ? "suspended" : "active"]);
    }
  });
});
afterAll(() => app.close());

test("everyone is told, confirms once, and HR sees who has not", async () => {
  for (const who of ["pro", "worker"] as const) expect((await as(who, "post", "/announcements", { title: "x", body: "x", needsAck: false })).status).toBe(403);
  expect((await as("hr", "post", "/announcements", { title: " ", body: "x", needsAck: false })).status).toBe(400);
  id = (await as("hr", "post", "/announcements", { title: "SECRET Summer hours", body: "No outdoor work 10:00 to 15:30", needsAck: true })).body.id;
  const notes = await withDb(OWNER_URL, (c) => c.query("select user_id, data from notification where org_id = $1", [org]));
  expect(notes.rows.map((n) => n.user_id).sort()).toEqual([people.pro, people.worker].sort()); // not the author, not people without access
  expect(JSON.stringify(notes.rows)).not.toContain("SECRET");

  expect(await list("worker")).toEqual([{ id, title: "SECRET Summer hours", body: "No outdoor work 10:00 to 15:30", needsAck: true, mine: false, createdAt: expect.any(String), readAt: null }]);
  for (let i = 0; i < 2; i++) expect((await as("worker", "post", `/announcements/${id}/read`)).status).toBe(200);
  expect((await list("worker"))[0].readAt).not.toBeNull();
  expect((await list("pro"))[0].readAt).toBeNull();
  expect(await list("hr")).toMatchObject([{ mine: true, confirmed: 1, members: 2, withdrawn: false }]);
  expect((await as("hr", "get", `/announcements/${id}/readers`)).body.items).toEqual([{ name: "pro", readAt: null }, { name: "worker", readAt: expect.any(String) }]);
  for (const path of ["readers", "withdraw"]) expect((await as("worker", path === "readers" ? "get" : "post", `/announcements/${id}/${path}`)).status).toBe(403);
});

test("only this company's own members, also in the database; withdrawing takes it away", async () => {
  const s = loadSeed();
  const a = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/announcements/${id}/readers`).set(a)).status).toBe(404);
  expect((await http.post(`/orgs/${orgId(s, "A")}/announcements/${id}/read`).set(a)).status).toBe(404);
  const sql = (who: Who, q: string, params: unknown[] = [], delegation = "") =>
    withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)", [people[who], org, delegation]);
      return c.query(q, params);
    });
  expect((await sql("hr", "select 1 from announcement")).rowCount).toBe(1);
  expect((await sql("hr", "select 1 from announcement", [], uuidv7())).rowCount).toBe(0); // an agency
  await as("pro", "post", `/announcements/${id}/read`);
  expect((await sql("hr", "select 1 from announcement_ack")).rowCount).toBe(2);
  expect((await sql("worker", "select 1 from announcement_ack")).rowCount).toBe(1);
  expect((await sql("worker", "update announcement set withdrawn_at = now()")).rowCount).toBe(0);
  await expect(sql("worker", "insert into announcement (id, org_id, title, body, needs_ack, created_by) values ($1, $2, 'x', 'x', false, $3)", [uuidv7(), org, people.worker])).rejects.toThrow(/row-level security/);
  await expect(sql("hr", "insert into announcement_ack (announcement_id, user_id, org_id) values ($1, $2, $3)", [id, people.worker, org])).rejects.toThrow(/row-level security/);
  await expect(sql("hr", "update announcement set body = 'changed'")).rejects.toThrow(/permission denied/);

  expect((await as("hr", "post", `/announcements/${id}/withdraw`)).status).toBe(200);
  expect((await as("hr", "post", `/announcements/${id}/withdraw`)).status).toBe(404);
  expect([await list("worker"), await list("pro")]).toEqual([[], []]);
  expect(await list("hr")).toMatchObject([{ withdrawn: true }]);
  expect((await as("pro", "post", `/announcements/${id}/read`)).status).toBe(404);
});
