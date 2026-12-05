import type { INestApplication } from "@nestjs/common";
import { isQatarIban } from "@saqrih/calculations";
import { v7 as uuidv7 } from "uuid";
import { WpsExports } from "../src/payroll/payroll.controller";
import { clock } from "../src/worker/queue";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M11.1: salary details, the monthly payroll, approval by a second person, and the WPS file. Uses its own company,
// so every employee, amount and account here is this file's. All data is synthetic.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const org = uuidv7();
const people = { admin: uuidv7(), hr: uuidv7(), finance: uuidv7(), pro: uuidv7(), auditor: uuidv7(), worker: uuidv7() };
const ROLE: Record<keyof typeof people, string> = { admin: "company_admin", hr: "hr_manager", finance: "finance", pro: "pro_officer", auditor: "auditor", worker: "employee_self" };
const QID = "0d0c0000-0000-7000-8000-000000000001";
const employees: string[] = [];
let payroll = "";

function iban(bank: string, account: string): string {
  for (let c = 2; c < 99; c++) {
    const v = `QA${String(c).padStart(2, "0")}${bank}${account.padStart(21, "0")}`;
    if (isQatarIban(v)) return v;
  }
  throw new Error("no checksum");
}
const PAYER = iban("QNBA", "900100");
const as = async (who: keyof typeof people, method: "get" | "post" | "put" | "patch", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const PAY = { basic: 3000, housing: 500, food: 0, transport: 250.5, bank: "QNB", account: "1234567890" };
const LINE = {
  included: true, days: 30, basic: 3000, housing: 500, food: 0, transport: 250.5, overtime: 0, overtimeHours: 0, otherIncome: 0, deductions: 0, deductionCode: null, paymentType: null, notes: null,
};
const view = async (who: keyof typeof people = "finance") => (await as(who, "get", `/payrolls/${payroll}`)).body;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Payroll Test W.L.L. (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const [k, id] of Object.entries(people)) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [id, `${id}@sample.test`, `${k} (sample)`]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [
        uuidv7(), org, id, ROLE[k as keyof typeof people],
      ]);
    }
  });
  for (const [i, name] of ["First Worker", "Second, Worker", "Third Worker"].entries()) {
    const r = await as("hr", "post", "/employees", { staffNo: `P-${i + 1}`, fullName: name, status: "active" });
    expect(r.status).toBe(201);
    employees.push(r.body.id);
  }
  for (const i of [0, 1]) expect((await as("hr", "post", "/documents", { typeId: QID, employeeId: employees[i], number: `2782200100${i}` })).status).toBe(201);
});
afterAll(() => app.close());

test("salary and bank details: saved, masked, encrypted, and checked", async () => {
  expect((await as("hr", "get", `/employees/${employees[0]}/pay`)).body).toEqual({ pay: null });
  // The first save needs an account.
  const { account, ...noAccount } = PAY;
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, noAccount)).status).toBe(400);
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, { ...PAY, account: "QA00QNBA000000000000000000001" })).body.error).toBe("invalid_iban");
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, { ...PAY, bank: "ZZZ" })).status).toBe(400);
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, { ...PAY, basic: 10.005 })).status).toBe(400);
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, PAY)).status).toBe(200);
  expect((await as("hr", "put", `/employees/${employees[0]}/pay`, { ...noAccount, food: 10 })).status).toBe(200); // keeps the account
  expect((await as("hr", "get", `/employees/${employees[0]}/pay`)).body.pay).toEqual({ basic: 3000, housing: 500, food: 10, transport: 250.5, bank: "QNB", accountMasked: "•••• 7890" });
  await as("hr", "put", `/employees/${employees[0]}/pay`, PAY);
  expect((await as("hr", "put", `/employees/${employees[1]}/pay`, { ...PAY, bank: "CBQ", account: iban("CBQA", "55") })).status).toBe(200);
  const raw = await withDb(OWNER_URL, async (c) => (await c.query("select account_enc from employee_pay where employee_id = $1", [employees[0]])).rows[0].account_enc as Buffer);
  expect(raw.toString("latin1")).not.toContain(account);
});

test("a month's payroll: who is missing, what is wrong, and corrections", async () => {
  expect((await as("finance", "post", "/payrolls", { month: "2026-11" })).status).toBe(403);
  expect((await as("hr", "post", "/payrolls", { month: "2026-13" })).status).toBe(400);
  payroll = (await as("hr", "post", "/payrolls", { month: "2026-11" })).body.id;
  let p = await view();
  expect(p.lines.map((l: { staffNo: string }) => l.staffNo)).toEqual(["P-1", "P-2"]);
  expect(p.missing).toEqual([{ employeeId: employees[2], staffNo: "P-3", fullName: "Third Worker" }]);
  expect(p.issues).toEqual([{ employeeId: null, level: "error", code: "no_employer" }]);
  expect(p.canApprove).toBe(false);

  const employer = { employerEid: "12345678", payerEid: "12345678", payerBank: "QNB", payerIban: PAYER };
  expect((await as("hr", "put", "/payroll-employer", { ...employer, payerBank: "HSB" })).status).toBe(400); // no full specification on file
  expect((await as("hr", "put", "/payroll-employer", employer)).status).toBe(200);
  expect((await as("hr", "get", "/payroll-employer")).body.employer).toEqual({ employerEid: "12345678", payerEid: "12345678", payerBank: "QNB", ibanMasked: "•••• 0100" });

  // The third worker gets salary details but has no Qatar ID; starting the month again adds only them.
  await as("hr", "put", `/employees/${employees[2]}/pay`, { ...PAY, account: "99887766" });
  expect((await as("hr", "patch", `/payrolls/${payroll}/lines/${employees[0]}`, { ...LINE, deductions: 100, deductionCode: "04" })).status).toBe(200);
  expect((await as("hr", "post", "/payrolls", { month: "2026-11" })).body.id).toBe(payroll);
  p = await view();
  expect(p.missing).toEqual([]);
  expect(p.lines[0].net).toBe(3650.5); // the correction survived
  expect(p.issues).toEqual([{ employeeId: employees[2], level: "error", code: "no_qid" }]);
  expect((await as("finance", "post", `/payrolls/${payroll}/approve`, { fingerprint: p.fingerprint })).body.error).toBe("payroll_has_errors");
  expect((await as("hr", "patch", `/payrolls/${payroll}/lines/${employees[2]}`, { ...LINE, included: false })).status).toBe(200);
  p = await view();
  expect(p.issues).toEqual([]);
  expect(p.total).toBe(7401);
});

test("people employed for part of the month are included; others are not", async () => {
  const mk = async (staffNo: string, extra: object) => {
    const id = (await as("hr", "post", "/employees", { staffNo, fullName: `${staffNo} Person`, ...extra })).body.id as string;
    expect((await as("hr", "put", `/employees/${id}/pay`, { ...PAY, account: `77${staffNo.replace(/\D/g, "")}000` })).status).toBe(200);
  };
  await mk("Q-1", { status: "left", leftOn: "2025-02-01" });
  await mk("Q-2", { status: "left", leftOn: "2025-01-31" });
  await mk("Q-3", { status: "active", joinedOn: "2025-02-28" });
  await mk("Q-4", { status: "active", joinedOn: "2025-03-01" });
  await mk("Q-5", { status: "inactive" });
  const id = (await as("hr", "post", "/payrolls", { month: "2025-02" })).body.id;
  const staff = (await as("hr", "get", `/payrolls/${id}`)).body.lines.map((l: { staffNo: string }) => l.staffNo);
  expect(staff.filter((x: string) => x.startsWith("Q"))).toEqual(["Q-1", "Q-3"]);
});

test("a second person approves exactly what they saw; the file is the specified one; then it is locked", async () => {
  const seen = await view();
  expect(seen.canApprove).toBe(true);
  expect((await view("admin")).canApprove).toBe(true);
  expect((await as("hr", "post", `/payrolls/${payroll}/approve`, { fingerprint: seen.fingerprint })).status).toBe(403);

  // A bank account changed after the approver looked: nothing is approved.
  await as("hr", "put", `/employees/${employees[0]}/pay`, { ...PAY, account: "5555555555" });
  expect((await as("finance", "post", `/payrolls/${payroll}/approve`, { fingerprint: seen.fingerprint })).body.error).toBe("payroll_changed");

  // An admin who edited even one amount, or one bank account, cannot approve.
  const admin = async () => (await as("admin", "post", `/payrolls/${payroll}/approve`, { fingerprint: (await view("admin")).fingerprint })).body.error;
  await as("admin", "put", `/employees/${employees[0]}/pay`, PAY);
  expect(await admin()).toBe("own_payroll");
  await as("hr", "put", `/employees/${employees[0]}/pay`, PAY);
  await as("admin", "patch", `/payrolls/${payroll}/lines/${employees[1]}`, { ...LINE, notes: "Checked" });
  expect(await admin()).toBe("own_payroll");

  expect((await as("finance", "get", `/payrolls/${payroll}/file`)).status).toBe(404);
  const now = clock.now;
  clock.now = () => new Date("2026-12-01T22:07:00Z"); // 01:07 the next day in Qatar
  try {
    const fingerprint = (await view()).fingerprint;
    const both = await Promise.all([1, 2].map(() => as("finance", "post", `/payrolls/${payroll}/approve`, { fingerprint })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  } finally {
    clock.now = now;
  }
  const f = await as("finance", "get", `/payrolls/${payroll}/file`);
  expect(f.headers["content-disposition"]).toBe('attachment; filename="SIF_12345678_QNB_20261202_0107.csv"');
  const lines = f.text.split("\r\n");
  expect(lines[1]).toBe(`12345678,20261202,0107,12345678,,QNB,${PAYER},202611,7401.00,2,1`);
  expect(lines.slice(3)).toEqual([
    "000001,27822001000,,First Worker,QNB,1234567890,M,30,3650.50,3000.00,0.00,750.50,100.00,,,500.00,0.00,250.50,0.00,04,,",
    `000002,27822001001,,"Second, Worker",CBQ,${iban("CBQA", "55")},M,30,3750.50,3000.00,0.00,750.50,0.00,,Checked,500.00,0.00,250.50,0.00,0,,`,
    "",
  ]);

  // Locked: in the API and in the database. Later changes do not touch the approved file.
  expect((await as("hr", "patch", `/payrolls/${payroll}/lines/${employees[0]}`, LINE)).body.error).toBe("payroll_approved");
  expect((await as("hr", "post", "/payrolls", { month: "2026-11" })).body.error).toBe("payroll_approved");
  await withDb(OWNER_URL, (c) => expect(c.query("update payroll_line set deductions = 1 where payroll_id = $1", [payroll])).rejects.toThrow(/approved/));
  await as("hr", "put", `/employees/${employees[0]}/pay`, { ...PAY, account: "4444444444" });
  expect((await as("finance", "get", `/payrolls/${payroll}/file`)).text).toBe(f.text);
});

test("reopening allows a correction and keeps the old file in the history", async () => {
  expect((await as("hr", "post", `/payrolls/${payroll}/reopen`)).status).toBe(403);
  expect((await as("finance", "post", `/payrolls/${payroll}/reopen`)).status).toBe(200);
  expect((await as("finance", "post", `/payrolls/${payroll}/reopen`)).status).toBe(404);
  expect((await as("finance", "get", `/payrolls/${payroll}/file`)).status).toBe(404);
  expect((await as("hr", "patch", `/payrolls/${payroll}/lines/${employees[0]}`, LINE)).status).toBe(200);
  expect((await as("finance", "post", `/payrolls/${payroll}/approve`, { fingerprint: (await view()).fingerprint })).status).toBe(200);
  const { files } = await view();
  expect(files.map((f: { total: number; withdrawnAt: string | null; downloadedAt: string | null }) => [f.total, !!f.withdrawnAt, !!f.downloadedAt])).toEqual([[7501, false, false], [7401, true, true]]);
  const actions = await withDb(OWNER_URL, async (c) => (await c.query("select distinct action from audit_event where org_id = $1 and outcome = 'allowed' and action like 'payroll.%'", [org])).rows.map((r) => r.action));
  expect(actions).toEqual(expect.arrayContaining(["payroll.approve", "payroll.download", "payroll.reopen", "payroll.line_update", "payroll.pay_update", "payroll.employer_update"]));
});

test("payslips: only once published, only one's own, and gone again when the payroll is reopened", async () => {
  await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [employees[0], people.worker]));
  const mine = async () => (await as("worker", "get", "/self/payslips")).body.items;
  expect(await mine()).toEqual([]);
  expect((await as("hr", "post", `/payrolls/${payroll}/publish`)).status).toBe(403);
  expect((await as("finance", "post", `/payrolls/${payroll}/publish`)).status).toBe(200);
  expect(await mine()).toEqual([
    { month: "2026-11", days: 30, basic: 3000, housing: 500, food: 0, transport: 250.5, overtime: 0, overtimeHours: 0, otherIncome: 0, deductions: 0, deductionCode: null, net: 3750.5 },
  ]);
  expect((await as("finance", "get", "/self/payslips")).status).toBe(403);
  // The same login in another company, or with nobody linked, gets nothing.
  await withDb(OWNER_URL, (c) => c.query("update employee set user_id = null where id = $1", [employees[0]]));
  expect(await mine()).toEqual([]);
  await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [employees[0], people.worker]));
  await as("finance", "post", `/payrolls/${payroll}/reopen`);
  expect(await mine()).toEqual([]);
  clock.now = ((now) => () => new Date(now().getTime() - 3_600_000))(clock.now); // another minute, another file name
  expect((await as("finance", "post", `/payrolls/${payroll}/approve`, { fingerprint: (await view()).fingerprint })).status).toBe(200);
  expect(await mine()).toEqual([]); // published again only when someone says so
});

test("salary sheet: every row or none; unchanged rows are not edits", async () => {
  const { token } = await import("./helpers");
  const upload = async (who: "hr" | "finance" | "admin", text: string) =>
    http.post(`/orgs/${org}/salaries`).set("Authorization", `Bearer ${await token(people[who], org)}`).set("Content-Type", "text/csv").send(text);
  const sheet = await as("hr", "get", "/salaries.csv");
  expect(sheet.text).toContain("P-2,\"Second, Worker\",3000,500,0,250.5,\r\n");
  expect((await upload("finance", sheet.text)).status).toBe(403);
  expect((await upload("hr", "Staff No,Basic\nP-1,5")).body.error).toBe("missing_columns");
  const editor = async (i: number) => withDb(OWNER_URL, async (c) => (await c.query("select updated_by, basic, bank, account_last4 from employee_pay where employee_id = $1", [employees[i]])).rows[0]);

  // Sent back untouched by the admin: nothing is saved, and the admin has edited nothing.
  expect((await upload("admin", sheet.text)).body).toMatchObject({ errors: [], saved: 0 });
  expect((await editor(0)).updated_by).toBe(people.hr);

  const head = "Staff No,Full Name,Basic,Housing,Food,Transport,IBAN\n";
  const good = `P-1,,"3,100.50",500,,250.5,${iban("DOHB", "123456")}\n`;
  const bad = await upload("hr", `${head}${good}P-1,,1,,,,\nX-9,,1,,,,\nP-2,,1e3,,,,\nP-2x,,,,,,\nP-3,,,5,,,\nQ-1,,10,,,,0012345678\n`);
  expect(bad.body).toEqual({
    errors: [{ row: 3, code: "duplicate" }, { row: 4, code: "staff_no" }, { row: 5, code: "amount" }, { row: 7, code: "basic" }, { row: 8, code: "iban" }],
    saved: 0, unchanged: 0,
  });
  expect((await editor(0)).basic).toBe(300000);
  expect((await upload("hr", head + good)).body).toEqual({ errors: [], saved: 1, unchanged: 0 });
  expect(await editor(0)).toEqual({ updated_by: people.hr, basic: 310050, bank: "DBQ", account_last4: "3456" });
  expect((await upload("hr", head + good)).body).toEqual({ errors: [], saved: 0, unchanged: 1 });
});

test("the next month is compared with the last approved file", async () => {
  const nov = payroll;
  const id = (await as("hr", "post", "/payrolls", { month: "2026-12" })).body.id;
  await as("hr", "post", "/documents", { typeId: QID, employeeId: employees[2], number: "27822001002" });
  await as("hr", "patch", `/payrolls/${id}/lines/${employees[1]}`, { ...LINE, included: false });
  await as("hr", "patch", `/payrolls/${id}/lines/${employees[0]}`, { ...LINE, otherIncome: 400 });
  const p = (await as("finance", "get", `/payrolls/${id}`)).body;
  expect(p.previous).toEqual({ month: "2026-11", total: 7501, stopped: ["Second, Worker"] });
  const warnings = p.issues.filter((i: { employeeId: string }) => employees.includes(i.employeeId)).map((i: { employeeId: string; code: string }) => [employees.indexOf(i.employeeId), i.code]);
  expect(warnings).toEqual([[0, "account_changed"], [0, "net_changed"], [2, "new_person"]]);
  expect((await view()).previous).toBeNull();
  expect(payroll).toBe(nov);
});

test("production cannot download the file", async () => {
  const exports = app.get(WpsExports) as { enabled: boolean };
  exports.enabled = false;
  try {
    expect((await as("finance", "get", `/payrolls/${payroll}/file`)).body.error).toBe("wps_export_disabled");
    expect((await view()).downloadsEnabled).toBe(false);
  } finally {
    exports.enabled = true;
  }
});

test("nobody else sees salaries: other roles, other companies, and the database itself", async () => {
  for (const who of ["pro", "auditor", "worker"] as const) {
    for (const path of ["/payrolls", `/payrolls/${payroll}`, `/payrolls/${payroll}/file`, "/payroll-employer", `/employees/${employees[0]}/pay`]) expect((await as(who, "get", path)).status).toBe(403);
  }
  const a = orgId(s, "A");
  const other = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
  expect((await http.get(`/orgs/${org}/payrolls`).set(other)).status).toBe(404);
  expect((await http.get(`/orgs/${a}/payrolls/${payroll}`).set(other)).status).toBe(404);
  expect((await http.get(`/orgs/${a}/payrolls/${payroll}/file`).set(other)).status).toBe(404);
  expect((await http.get(`/orgs/${a}/employees/${employees[0]}/pay`).set(other)).body).toEqual({ pay: null });
  expect((await http.put(`/orgs/${a}/employees/${employees[0]}/pay`).set(other).send(PAY)).status).toBe(404);

  const visible = (userId: string, orgIdNow: string, delegation: string) =>
    withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)", [userId, orgIdNow, delegation]);
      const n: number[] = [];
      for (const t of ["payroll_employer", "employee_pay", "payroll", "payroll_line", "payroll_file"]) n.push((await c.query(`select 1 from ${t} where org_id = $1`, [org])).rowCount ?? 0);
      return n;
    });
  expect((await visible(people.finance, org, "")).every((n) => n > 0)).toBe(true);
  for (const r of [await visible(people.worker, org, ""), await visible(people.finance, org, uuidv7()), await visible(user(s, "A", "company_admin").id, a, "")]) expect(r).toEqual([0, 0, 0, 0, 0]);
});
