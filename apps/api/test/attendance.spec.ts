import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { monthRange, summarise } from "../src/attendance/summary";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb } from "./helpers";

// M12.5: workers clock in and out; HR corrects, approves, and payroll gets the overtime hours. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
const org = uuidv7();
const ROLE = { hr: "hr_manager", hr2: "hr_manager", pro: "pro_officer", worker: "employee_self", other: "employee_self" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
const emp: Record<string, string> = {};
const as = async (who: Who, method: "get" | "post", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
// Last month, in Qatar time: always in the past.
const now = new Date(Date.now() + 3 * 3_600_000);
const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const at = (day: string, time: string) => `${month}-${day}T${time}:00+03:00`;

beforeAll(async () => {
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Attendance Test (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), org, people[k], ROLE[k]]);
    }
  });
  for (const k of ["worker", "other", "hr"] as const) {
    emp[k] = (await as("hr2", "post", "/employees", { staffNo: `T-${k}`, fullName: `${k} Person`, status: "active" })).body.id;
    await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [emp[k], people[k]]));
  }
});
afterAll(() => app.close());

test("daily overtime beyond 8 hours, counted on the day the shift started", () => {
  const e = (a: string, b: string | null) => ({ startsAt: new Date(a), endsAt: b ? new Date(b) : null });
  expect(summarise([
    e("2026-03-01T09:00:00+03:00", "2026-03-01T19:30:00+03:00"), // 10:30
    e("2026-03-02T08:00:00+03:00", "2026-03-02T12:00:00+03:00"), e("2026-03-02T13:00:00+03:00", "2026-03-02T18:00:00+03:00"), // 9:00 in two parts
    e("2026-03-03T22:00:00+03:00", "2026-03-04T05:00:00+03:00"), // a night shift: 7:00 on the 3rd
    e("2026-03-05T08:00:00+03:00", null),
  ])).toEqual({ days: 3, workedMinutes: 630 + 540 + 420, overtimeMinutes: 150 + 60, open: 1 });
  expect(monthRange("2026-12").map((d) => d.toISOString())).toEqual(["2026-11-30T21:00:00.000Z", "2026-12-31T21:00:00.000Z"]);
});

test("a worker clocks in and out, once at a time", async () => {
  expect((await as("worker", "post", "/self/attendance/clock-out")).body.error).toBe("not_clocked_in");
  expect((await as("worker", "post", "/self/attendance/clock-in")).status).toBe(201);
  expect((await as("worker", "post", "/self/attendance/clock-in")).body.error).toBe("already_clocked_in");
  const current = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
  expect((await as("hr", "post", `/employees/${emp.worker}/attendance/approve`, { month: current })).body.error).toBe("open_entries");
  expect((await as("worker", "post", "/self/attendance/clock-out")).status).toBe(200);
  const mine = (await as("worker", "get", `/self/attendance?month=${current}`)).body;
  expect(mine).toMatchObject({ summary: { days: 1, open: 0 }, approval: null, entries: [{ source: "clock", changed: false }] });
  expect((await as("other", "get", `/self/attendance?month=${current}`)).body.entries).toEqual([]);
});

test("HR adds and corrects time with a reason, approves the month, and payroll gets the overtime", async () => {
  const base = `/employees/${emp.worker}/attendance`;
  const add = (s: string, e: string, reason = "Paper timesheet") => as("hr", "post", base, { startsAt: s, endsAt: e, reason });
  expect((await add(at("02", "09:00"), at("02", "19:30"))).status).toBe(201);
  const second = (await add(at("03", "08:00"), at("03", "12:00"))).body.id;
  expect((await add(at("03", "11:00"), at("03", "13:00"))).body.error).toBe("overlaps");
  expect((await add(at("03", "13:00"), at("03", "12:00"))).body.error).toBe("invalid_times");
  expect((await add(at("03", "13:00"), at("04", "14:00"))).body.error).toBe("invalid_times"); // over 24 hours
  expect((await as("hr", "post", base, { startsAt: at("03", "13:00"), endsAt: at("03", "18:00"), reason: " " })).status).toBe(400);
  expect((await as("hr", "post", `/attendance/${second}/correct`, { startsAt: at("03", "08:00"), endsAt: at("03", "17:00"), reason: "Left at 17:00" })).status).toBe(200);
  const one = (await as("hr", "get", `${base}?month=${month}`)).body;
  expect(one).toMatchObject({ employeeName: "worker Person", summary: { days: 2, workedMinutes: 630 + 540, overtimeMinutes: 150 + 60 } });
  const kept = await withDb(OWNER_URL, (c) => c.query("select old_ends, reason from attendance_change where entry_id = $1 order by created_at", [second]));
  expect(kept.rows.map((r) => r.reason)).toEqual(["Paper timesheet", "Left at 17:00"]);

  expect((await as("hr", "post", `/employees/${emp.hr}/attendance/approve`, { month })).body.error).toBe("own_timesheet");
  expect((await as("hr", "post", `${base}/approve`, { month })).status).toBe(200);
  expect((await as("hr", "post", `${base}/approve`, { month })).body.error).toBe("month_approved");
  expect((await add(at("10", "08:00"), at("10", "09:00"))).body.error).toBe("month_approved");
  expect((await as("hr", "post", `/attendance/${second}/correct`, { startsAt: at("03", "08:00"), endsAt: at("03", "18:00"), reason: "x" })).body.error).toBe("month_approved");
  expect((await as("worker", "get", `/self/attendance?month=${month}`)).body.approval).toMatchObject({ overtimeMinutes: 210, by: "hr" });
  expect((await as("hr", "get", `/attendance?month=${month}`)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ employeeId: emp.worker, approved: true, overtimeMinutes: 210 })]));

  const pay = http.put(`/orgs/${org}/employees/${emp.worker}/pay`).set("Authorization", `Bearer ${await token(people.hr2, org)}`);
  expect((await pay.send({ basic: 3000, housing: 0, food: 0, transport: 0, bank: "QNB", account: "12345678" })).status).toBe(200);
  const made = await as("hr", "post", "/payrolls", { month });
  expect([made.status, made.body.error]).toEqual([200, undefined]);
  const payroll = made.body.id;
  const got = await as("hr", "get", `/payrolls/${payroll}`);
  expect([got.status, got.body.error]).toEqual([200, undefined]);
  const lines = got.body.lines as { staffNo: string; overtimeHours: number }[];
  expect(lines.find((l) => l.staffNo === "T-worker")?.overtimeHours).toBe(3.5);

  expect((await as("hr", "post", `${base}/reopen`, { month })).status).toBe(200);
  expect((await as("hr", "post", `${base}/reopen`, { month })).status).toBe(404);
  expect((await add(at("10", "08:00"), at("10", "09:00"))).status).toBe(201);
});

test("only HR and that worker: other roles, other companies, agencies and the database itself", async () => {
  for (const who of ["pro", "worker"] as const) {
    expect((await as(who, "get", `/attendance?month=${month}`)).status).toBe(403);
    expect((await as(who, "post", `/employees/${emp.worker}/attendance`, { startsAt: at("05", "08:00"), endsAt: at("05", "09:00"), reason: "x" })).status).toBe(403);
  }
  expect((await as("pro", "post", "/self/attendance/clock-in")).status).toBe(403);
  const s = loadSeed();
  const a = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/employees/${emp.worker}/attendance?month=${month}`).set(a)).status).toBe(404);

  const sql = (who: Who, q: string, params: unknown[] = [], delegation = "") =>
    withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)", [people[who], org, delegation]);
      return c.query(q, params);
    });
  for (const q of ["select 1 from attendance_entry", "select 1 from attendance_change"]) {
    expect((await sql("hr", q)).rowCount).toBeGreaterThan(0);
    expect((await sql("other", q)).rowCount).toBe(0);
    expect((await sql("hr", q, [], uuidv7())).rowCount).toBe(0); // an agency
  }
  expect((await sql("worker", "select 1 from attendance_change")).rowCount).toBe(0);
  expect((await sql("worker", "update attendance_entry set starts_at = starts_at - interval '1 hour' where ends_at is not null")).rowCount).toBe(0);
  await expect(sql("worker", "insert into attendance_entry (id, org_id, employee_id, starts_at, ends_at, source, created_by) values ($1, $2, $3, now() - interval '9 hours', now(), 'hr', $4)",
    [uuidv7(), org, emp.worker, people.worker])).rejects.toThrow(/row-level security/);
  await expect(sql("worker", "insert into attendance_month (employee_id, org_id, month, worked_minutes, overtime_minutes, approved_by) values ($1, $2, '2020-01', 0, 0, $3)",
    [emp.worker, org, people.worker])).rejects.toThrow(/row-level security/);
  await expect(sql("hr", "delete from attendance_change")).rejects.toThrow(/permission denied/);
});
