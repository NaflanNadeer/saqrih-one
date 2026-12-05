import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, startApp, token, withDb } from "./helpers";

// M14.1: the dashboard and monthly reports. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
const org = uuidv7();
const ROLE = { hr: "hr_manager", fin: "finance", worker: "employee_self" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
const as = async (who: Who, path: string, body?: object) => {
  const r = (body ? http.post(`/orgs/${org}${path}`) : http.get(`/orgs/${org}${path}`)).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const month = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);

beforeAll(async () => {
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Insights Test (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), org, people[k], ROLE[k]]);
    }
  });
  const emp = (await as("hr", "/employees", { staffNo: "I-1", fullName: "=HYPERLINK(\"x\")", status: "active", joinedOn: `${month}-01` })).body.id;
  await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [emp, people.worker]));
  await as("worker", "/self/requests", { type: "salary_certificate", text: "SECRET bank", urgent: true });
  await as("worker", "/self/attendance/clock-in", {});
});
afterAll(() => app.close());

test("each role sees only the parts it may", async () => {
  expect((await as("hr", "/dashboard")).body).toEqual({
    people: { active: 1, joinedThisMonth: 1 },
    requests: { open: 1, urgent: 1 },
    leave: { pending: 0, awayToday: 0 },
    attendance: { clockedIn: 1, unapprovedLastMonth: 0 },
    payroll: { month: expect.stringMatching(/^20\d\d-\d\d$/), state: "none" },
  });
  expect(Object.keys((await as("fin", "/dashboard")).body).sort()).toEqual(["payroll", "people"]);
  expect((await as("worker", "/dashboard")).body).toEqual({});
});

test("monthly reports: permission per report, no free text, safe from spreadsheet formulas, audited", async () => {
  const csv = async (who: Who, kind: string) => as(who, `/reports/monthly/${kind}?month=${month}`);
  const requests = await csv("hr", "requests");
  expect([requests.status, requests.headers["content-type"]]).toEqual([200, "text/csv; charset=utf-8"]);
  expect(requests.text).toContain("Staff No,Employee,Request,Urgent,Status");
  expect(requests.text).toContain("'=HYPERLINK");
  expect(requests.text).not.toContain("SECRET");
  expect((await csv("hr", "attendance")).text).toMatch(/I-1,.*,0,0,0,1,no/);
  expect((await csv("hr", "headcount")).text).toContain("(none),(none),1,1,0");
  expect((await csv("fin", "leave")).status).toBe(403);
  expect((await csv("worker", "headcount")).status).toBe(403);
  expect((await csv("hr", "toString")).status).toBe(404);
  expect((await as("hr", "/reports/monthly/leave?month=2026-13")).status).toBe(400);
  const audit = await withDb(OWNER_URL, (c) => c.query("select resource_id from audit_event where org_id = $1 and action = 'report.export'", [org]));
  expect(audit.rows.map((r) => r.resource_id)).toEqual(expect.arrayContaining([`requests:${month}`, `attendance:${month}`]));
});
