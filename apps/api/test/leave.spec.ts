import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { APP_URL, OWNER_URL, inDays, loadSeed, orgId, qToday, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M12.1: workers ask for leave, HR decides, the annual balance follows. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const org = uuidv7();
const ROLE = { hr: "hr_manager", finance: "finance", worker: "employee_self", other: "employee_self" } as const;
const people = { hr: uuidv7(), finance: uuidv7(), worker: uuidv7(), other: uuidv7() };
const emp = { worker: "", other: "" };
const as = async (who: keyof typeof people, method: "get" | "post" | "put", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const leave = (type: string, from: number, to: number, note?: string) => ({ type, startsOn: inDays(from), endsOn: inDays(to), ...(note ? { note } : {}) });

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Leave Test W.L.L. (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(people) as (keyof typeof people)[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), org, people[k], ROLE[k]]);
    }
  });
  for (const k of ["worker", "other"] as const) {
    emp[k] = (await as("hr", "post", "/employees", { staffNo: `L-${k}`, fullName: `${k} Person`, status: "active", joinedOn: inDays(-400) })).body.id;
    await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [emp[k], people[k]]));
  }
});
afterAll(() => app.close());

test("a worker asks; HR sees it with the balance and approves; the balance falls; notifications never say why", async () => {
  expect((await as("worker", "get", "/self/leave")).body).toEqual({ balance: null, account: null, items: [] });
  expect((await as("hr", "put", `/employees/${emp.worker}/leave-balance`, { days: 10, asOf: inDays(1), contractDays: null })).status).toBe(400);
  expect((await as("hr", "put", `/employees/${emp.worker}/leave-balance`, { days: 10, asOf: qToday(), contractDays: null })).status).toBe(200);
  expect((await as("worker", "get", "/self/leave")).body.balance).toBe(10);

  expect((await as("worker", "post", "/self/leave", leave("annual", 5, 4))).status).toBe(400);
  expect((await as("worker", "post", "/self/leave", leave("annual", 5, 400))).status).toBe(400);
  const asked = await as("worker", "post", "/self/leave", leave("annual", 5, 8, "SECRET-NOTE"));
  expect(asked.status).toBe(201);
  expect((await as("worker", "get", "/self/leave")).body.balance).toBe(10); // not approved yet
  const waiting = (await as("hr", "get", "/leave?status=pending")).body.items;
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toMatchObject({ employeeName: "worker Person", type: "annual", days: 4, balance: 10, note: "SECRET-NOTE" });

  const id = asked.body.id;
  expect((await as("hr", "post", `/leave/${id}/decide`, { status: "approved" })).status).toBe(200);
  expect((await as("hr", "post", `/leave/${id}/decide`, { status: "rejected", reason: "late" })).body.error).toBe("leave_already_decided");
  expect((await as("worker", "get", "/self/leave")).body.balance).toBe(6);
  expect((await as("hr", "get", "/leave?status=approved")).body.items).toHaveLength(1);

  const sick = (await as("worker", "post", "/self/leave", leave("sick", 20, 21))).body.id;
  await as("hr", "post", `/leave/${sick}/decide`, { status: "rejected", reason: "SECRET-REASON" });
  expect((await as("worker", "get", "/self/leave")).body.items[0]).toMatchObject({ status: "rejected", reason: "SECRET-REASON" });
  const hrNotes = (await as("hr", "get", "/notifications")).body.items;
  const myNotes = (await as("worker", "get", "/notifications")).body.items;
  expect(hrNotes.map((n: { kind: string }) => n.kind)).toEqual(["leave.requested", "leave.requested"]);
  expect(myNotes.map((n: { data: { status: string } }) => n.data.status).sort()).toEqual(["approved", "rejected"]);
  expect(JSON.stringify([hrNotes, myNotes])).not.toMatch(/SECRET|sick|annual/);

  // HR cancels approved leave: the days come back.
  expect((await as("hr", "post", `/leave/${id}/decide`, { status: "cancelled" })).status).toBe(200);
  expect((await as("worker", "get", "/self/leave")).body.balance).toBe(10);
});

test("nobody is away twice, even when two requests arrive at once; withdrawing frees the dates", async () => {
  const both = await Promise.all([1, 2, 3].map(() => as("worker", "post", "/self/leave", leave("unpaid", 40, 45))));
  expect(both.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  expect((await as("hr", "post", `/employees/${emp.worker}/leave`, leave("annual", 45, 50))).body.error).toBe("leave_overlap");
  const id = both.find((r) => r.status === 201)!.body.id;
  expect((await as("other", "post", `/self/leave/${id}/cancel`)).status).toBe(404);
  expect((await as("worker", "post", `/self/leave/${id}/cancel`)).status).toBe(200);
  expect((await as("worker", "post", `/self/leave/${id}/cancel`)).status).toBe(404);
  const added = await as("hr", "post", `/employees/${emp.worker}/leave`, leave("annual", 45, 50));
  expect(added.status).toBe(201);
  expect((await as("worker", "post", `/self/leave/${added.body.id}/cancel`)).status).toBe(404); // approved: HR decides
});

test("a request waits for another one still being saved, then sees it", async () => {
  await withDb(OWNER_URL, async (c) => {
    await c.query("begin");
    await c.query("select pg_advisory_xact_lock(hashtextextended('leave:' || $1, 20))", [emp.worker]);
    await c.query(
      "insert into leave_request (id, org_id, employee_id, type, starts_on, ends_on, status, created_by) values ($1, $2, $3, 'annual', $4, $4, 'approved', $5)",
      [uuidv7(), org, emp.worker, inDays(70), people.hr],
    );
    const second = as("worker", "post", "/self/leave", leave("annual", 69, 71)).then((r) => r.body.error);
    await new Promise((done) => setTimeout(done, 700));
    await c.query("commit");
    expect(await second).toBe("leave_overlap");
  });
});

test("leave that began before the starting balance counts only from the next day", async () => {
  await as("hr", "post", `/employees/${emp.other}/leave`, leave("annual", -12, -8));
  await as("hr", "put", `/employees/${emp.other}/leave-balance`, { days: 5, asOf: inDays(-10), contractDays: 30 });
  // 5 + 10 days earned at 30 a year − the 2 days after the starting date.
  expect((await as("hr", "get", `/employees/${emp.other}/leave`)).body.balance).toBe(3.82);
});

test("payroll warns about unpaid leave without a deduction", async () => {
  const month = qToday().slice(0, 7);
  await as("hr", "put", `/employees/${emp.other}/pay`, { basic: 3000, housing: 0, food: 0, transport: 0, bank: "QNB", account: "12345678" });
  const p = (await as("hr", "post", "/payrolls", { month })).body.id;
  const codes = async () => (await as("hr", "get", `/payrolls/${p}`)).body.issues.map((i: { code: string }) => i.code);
  expect(await codes()).not.toContain("unpaid_leave");
  await as("hr", "post", `/employees/${emp.other}/leave`, leave("unpaid", 0, 0));
  expect(await codes()).toContain("unpaid_leave");
});

test("only HR and the worker: other roles, other companies, and the database itself", async () => {
  for (const path of ["/leave?status=pending", `/employees/${emp.worker}/leave`]) {
    expect((await as("finance", "get", path)).status).toBe(403);
    expect((await as("worker", "get", path)).status).toBe(403);
  }
  const a = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/employees/${emp.worker}/leave`).set(a)).body.items).toEqual([]);
  expect((await http.post(`/orgs/${orgId(s, "A")}/employees/${emp.worker}/leave`).set(a).send(leave("annual", 90, 91))).status).toBe(404);

  const asWorker = async (sql: string, params: unknown[], delegation = "", userId = people.worker) =>
    withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)", [userId, org, delegation]);
      return c.query(sql, params);
    });
  const seen = (await asWorker("select distinct employee_id from leave_request", [])).rows;
  expect(seen).toEqual([{ employee_id: emp.worker }]);
  for (const table of ["leave_request", "leave_account"]) {
    expect((await asWorker(`select 1 from ${table}`, [], "", people.hr)).rowCount).toBeGreaterThan(0);
    expect((await asWorker(`select 1 from ${table}`, [], uuidv7(), people.hr)).rowCount).toBe(0); // an agency's session
  }
  const insert = "insert into leave_request (id, org_id, employee_id, type, starts_on, ends_on, status, created_by) values ($1, $2, $3, 'annual', '2030-01-01', '2030-01-02', $4, $5)";
  await expect(asWorker(insert, [uuidv7(), org, emp.worker, "approved", people.worker])).rejects.toThrow(/row-level security/);
  await expect(asWorker(insert, [uuidv7(), org, emp.other, "pending", people.worker])).rejects.toThrow(/row-level security/);
  await expect(asWorker("update leave_account set opening_days = 99", [])).rejects.toThrow(/row-level security/);
});
