import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { OWNER_URL, loadSeed, orgId, startApp, token, tokenFor, withDb, type Seed } from "./helpers";

// M17.5: when someone leaves (or unlinks), they keep their own copy of what the employer recorded about them.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

/** A person linked to a new employee record of company A, with one document and one published payslip. */
async function linkedWorker() {
  const a = orgId(s, "A");
  const user = uuidv7();
  const emp = uuidv7();
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Sample Person')", [user, `h-${user.slice(-12)}@sample.test`]);
    await c.query("insert into employee (id, org_id, staff_no, full_name, job_title, joined_on, status) values ($1, $2, $3, 'Sample Worker', 'Driver', '2024-01-01', 'active')", [emp, a, `H-${emp.slice(-10)}`]);
    await c.query(
      "insert into document (id, org_id, type_id, employee_id, expires_on) values ($1, $2, (select id from document_type where built_in and subject = 'employee' and not has_number limit 1), $3, '2027-03-01')",
      [uuidv7(), a, emp],
    );
    const payroll = uuidv7();
    const month = `19${String(Math.floor(Math.random() * 100)).padStart(2, "0")}-${String(1 + Math.floor(Math.random() * 12)).padStart(2, "0")}`;
    await c.query("insert into payroll (id, org_id, month, editors) values ($1, $2, $3, '{}') on conflict do nothing", [payroll, a, month]);
    const pid = (await c.query<{ id: string }>("select id from payroll where org_id = $1 and month = $2", [a, month])).rows[0]!.id;
    await c.query("insert into payroll_line (payroll_id, employee_id, org_id, basic, housing, food, transport, deductions) values ($1, $2, $3, 300000, 50000, 0, 10000, 5000)", [pid, emp, a]);
    await c.query(
      "insert into payroll_file (id, payroll_id, org_id, file_name, content_enc, records, total, approved_by, published_at) select $1, $2, $3, $4, '\\x00', 1, 1, $5, now() where not exists (select 1 from payroll_file where payroll_id = $2)",
      [uuidv7(), pid, a, `h-${payroll}.csv`, user],
    );
  });
  const auth = { Authorization: `Bearer ${await token(user, null)}` };
  const hr = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  const code = (await http.post(`/orgs/${a}/employees/${emp}/link-code`).set(hr)).body.code as string;
  expect((await http.post("/me/employer-links").set(auth).send({ code })).status).toBe(200);
  return { a, user, emp, auth };
}

test("leaving keeps the person a copy; only they can see or delete it; the employer's records stay", async () => {
  const w = await linkedWorker();
  expect((await http.get("/me/employment-records").set(w.auth)).body).toEqual({ items: [] });
  await withDb(OWNER_URL, (c) => c.query("update employee set status = 'left', left_on = '2026-06-30' where id = $1", [w.emp]));

  const items = (await http.get("/me/employment-records").set(w.auth)).body.items as Record<string, unknown>[];
  expect(items).toHaveLength(1);
  const r = items[0]!;
  expect(r).toMatchObject({ employer: expect.any(String), employeeName: "Sample Worker", jobTitle: "Driver", joinedOn: "2024-01-01", leftOn: "2026-06-30", endedHow: "left" });
  expect(r.documents).toEqual([expect.objectContaining({ last4: null, expiresOn: "2027-03-01" })]);
  expect((r.payslips as Record<string, number>[]).some((p) => p.basic === 3000 && p.allowances === 600 && p.deductions === 50 && p.net === 3550)).toBe(true);

  // Nobody else sees it: another person, or the company.
  const other = uuidv7();
  await withDb(OWNER_URL, (c) => c.query("insert into app_user (id, email, display_name) values ($1, $2, 'Other')", [other, `o-${other.slice(-12)}@sample.test`]));
  expect((await http.get("/me/employment-records").set({ Authorization: `Bearer ${await token(other, null)}` })).body).toEqual({ items: [] });
  expect((await http.delete(`/me/employment-records/${r.id}`).set({ Authorization: `Bearer ${await token(other, null)}` })).status).toBe(404);
  expect((await http.get("/me/employment-records")).status).toBe(401);

  // Unlinking afterwards refreshes the same copy rather than adding a second one.
  expect((await http.delete(`/me/employer-links/${w.a}`).set(w.auth)).body).toEqual({ ok: true });
  expect((await http.get("/me/employment-records").set(w.auth)).body.items).toHaveLength(1);

  expect((await http.delete(`/me/employment-records/${r.id}`).set(w.auth)).body).toEqual({ ok: true });
  expect((await http.get("/me/employment-records").set(w.auth)).body).toEqual({ items: [] });
  const kept = await withDb(OWNER_URL, async (c) => (await c.query("select count(*)::int as n from employee where id = $1", [w.emp])).rows[0]);
  expect(kept).toEqual({ n: 1 });
});

test("ending the link while still employed keeps a copy marked unlinked", async () => {
  const w = await linkedWorker();
  expect((await http.delete(`/me/employer-links/${w.a}`).set(w.auth)).body).toEqual({ ok: true });
  const items = (await http.get("/me/employment-records").set(w.auth)).body.items as Record<string, unknown>[];
  expect(items).toEqual([expect.objectContaining({ endedHow: "unlinked", employeeName: "Sample Worker" })]);
});
