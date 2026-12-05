import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { type LetterFacts, letterLines, letterPdf } from "../src/requests/letter";
import { OWNER_URL, inDays, startApp, token, withDb } from "./helpers";

// M12.3: HR gets the letter a worker asked for, written from the record. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
const org = uuidv7();
const ROLE = { hr: "hr_manager", pro: "pro_officer", worker: "employee_self" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
let emp = "";
const as = async (who: Who, method: "get" | "post", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return body ? r.send(body) : r;
};
const ask = async (type: string) => (await as("worker", "post", "/self/requests", { type, text: "Please", urgent: false })).body.id as string;
const set = (sql: string) => withDb(OWNER_URL, (c) => c.query(`update employee set ${sql} where id = $1`, [emp]));
/** What the PDF says, with line breaks as spaces. */
const read = (pdf: Buffer) => [...pdf.toString("latin1").matchAll(/Td \((.*)\) Tj/g)].map((m) => (m[1] as string).replace(/\\([\\()])/g, "$1")).join(" ");

beforeAll(async () => {
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Letters Test W.L.L. (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), org, people[k], ROLE[k]]);
    }
  });
  emp = (await as("hr", "post", "/employees", { staffNo: "L-1", fullName: "Sample Person", status: "active" })).body.id;
  await set(`user_id = '${people.worker}'`);
});
afterAll(() => app.close());

test("a salary certificate is written from the record, checked by HR, then attached for the worker", async () => {
  const id = await ask("salary_certificate");
  const letter = `/staff-requests/${id}/letter`;
  expect((await as("hr", "get", letter)).body.error).toBe("letter_incomplete");
  await set("job_title = 'Site Engineer', joined_on = '2021-03-07'");
  expect((await as("hr", "post", letter)).body.error).toBe("letter_incomplete"); // no salary yet
  await withDb(OWNER_URL, (c) =>
    c.query("insert into employee_pay (employee_id, org_id, basic, housing, transport, bank, account_enc, account_last4, updated_by) values ($1, $2, 450000, 120050, 0, 'QNB', 'x', '0000', $3)", [emp, org, people.hr]));
  const types = (await as("hr", "get", "/document-types")).body.items as { id: string; code: string }[];
  const made = await as("hr", "post", "/documents", { typeId: types.find((y) => y.code === "QID")?.id, employeeId: emp, number: "29912345678", expiresOn: inDays(90) });
  expect(made.status).toBe(201);

  const got = await as("hr", "get", letter);
  expect([got.status, got.headers["content-type"]]).toEqual([200, "application/pdf"]);
  const text = read(got.body);
  expect(text).toContain("This is to certify that Sample Person (staff number L-1, Qatar ID 29912345678) has worked for Letters Test W.L.L. (sample) since 7 March 2021. Current job title: Site Engineer.");
  expect(text).toContain("Basic salary 4,500.00 Housing allowance 1,200.50 Total 5,700.50");
  expect((await as("worker", "get", `/self/requests/${id}`)).body.files).toEqual([]); // checking sends nothing
  const audited = await withDb(OWNER_URL, (c) => c.query("select action from audit_event where org_id = $1 and action in ('request.letter', 'document.number_reveal')", [org]));
  expect(audited.rows.map((r) => r.action).sort()).toEqual(["document.number_reveal", "request.letter"]);

  expect((await as("hr", "post", letter)).status).toBe(201);
  expect((await as("worker", "get", `/self/requests/${id}`)).body.files).toMatchObject([{ fileName: "salary-certificate.pdf", scanStatus: "pending", fromWorker: false }]);

  for (const who of ["pro", "worker"] as const) for (const m of ["get", "post"] as const) expect((await as(who, m, letter)).status).toBe(403);
  await as("hr", "post", `/staff-requests/${id}/status`, { status: "done" });
  expect((await as("hr", "get", letter)).body.error).toBe("request_closed");
});

test("other letters never show the salary; other requests have no letter; leavers get dates", async () => {
  const id = await ask("experience_letter");
  const text = async () => read((await as("hr", "get", `/staff-requests/${id}/letter`)).body);
  expect(await text()).toContain("Experience Letter");
  expect(await text()).not.toMatch(/salary|4,500/i);
  await set("status = 'left', left_on = '2026-01-31'");
  expect(await text()).toContain("as Site Engineer from 7 March 2021 to 31 January 2026.");
  await set("full_name = 'محمد'");
  expect((await as("hr", "get", `/staff-requests/${id}/letter`)).body.error).toBe("letter_characters");
  expect((await as("hr", "get", `/staff-requests/${await ask("payroll_query")}/letter`)).status).toBe(404);
});

test("missing or future dates stop the letter, and the longest record still fits the page", () => {
  const f: LetterFacts = {
    type: "salary_certificate", company: "W".repeat(200), crNo: "1", today: "2026-12-05", name: "M (x) ".repeat(33), staffNo: "9".repeat(40), jobTitle: "W".repeat(120),
    joinedOn: "2020-01-01", left: false, leftOn: null, qid: "29912345678", pay: { basic: 1, housing: 1, food: 1, transport: 1 },
  };
  for (const bad of [{ jobTitle: null }, { joinedOn: null }, { joinedOn: "2026-12-06" }, { left: true }, { left: true, leftOn: "2026-12-06" }, { pay: null }]) expect(letterLines({ ...f, ...bad })).toBeNull();
  const pdf = letterPdf(letterLines(f) ?? []) as Buffer;
  const ys = [...pdf.toString("latin1").matchAll(/Tf [\d.]+ (-?[\d.]+) Td/g)].map((m) => Number(m[1]));
  expect(Math.min(...ys)).toBeGreaterThan(90); // room to sign
  // The PDF's own index points at each object.
  const raw = pdf.toString("latin1");
  [...raw.matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => expect(raw.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true));
});
