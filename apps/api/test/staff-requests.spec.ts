import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { runJobs } from "../src/worker/runner";
import { APP_URL, OWNER_URL, inDays, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, withDb, type Seed } from "./helpers";

// M12.2: a worker asks HR for a letter; HR answers, attaches it and closes the request. Uses its own company.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const org = uuidv7();
const ROLE = { hr: "hr_manager", hr2: "hr_manager", pro: "pro_officer", worker: "employee_self", other: "employee_self" } as const;
type Who = keyof typeof ROLE;
const people = Object.fromEntries(Object.keys(ROLE).map((k) => [k, uuidv7()])) as Record<Who, string>;
const emp: Record<string, string> = {};
const PDF = Buffer.from("%PDF-1.4\n%test letter\n%%EOF\n");
const as = async (who: Who, method: "get" | "post", path: string, body?: object) => {
  const r = http[method](`/orgs/${org}${path}`).set("Authorization", `Bearer ${await token(people[who], org)}`);
  return Buffer.isBuffer(body) ? r.set("Content-Type", "application/pdf").send(body) : body ? r.send(body) : r;
};
const notes = async (who: Who) => (await as(who, "get", "/notifications")).body.items as { data: { status: string } }[];
const scan = async () => {
  for (let i = 0; i < 1000; i++) {
    const r = await runJobs(testDeps, new Date());
    if (r.done + r.retry + r.dead === 0) return;
  }
};
const testDeps = testWorkerDeps();
let id = "";

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'company', 'Requests Test W.L.L. (sample)', $2)", [org, `S-${org.slice(-8)}`]);
    for (const k of Object.keys(ROLE) as Who[]) {
      await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [people[k], `${people[k]}@sample.test`, k]);
      await c.query("insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where org_id is null and key = $4), 'active')", [uuidv7(), org, people[k], ROLE[k]]);
    }
  });
  for (const k of ["worker", "other"] as const) {
    emp[k] = (await as("hr", "post", "/employees", { staffNo: `R-${k}`, fullName: `${k} Person`, status: "active" })).body.id;
    await withDb(OWNER_URL, (c) => c.query("update employee set user_id = $2 where id = $1", [emp[k], people[k]]));
  }
});
afterAll(() => app.close());

test("from request to finished letter: both sides see the timeline, and are told without the text", async () => {
  expect((await as("worker", "post", "/self/requests", { type: "gift", text: "x", urgent: false })).status).toBe(400);
  id = (await as("worker", "post", "/self/requests", { type: "salary_certificate", text: "SECRET for the bank", urgent: true })).body.id;
  expect((await as("hr", "get", "/staff-requests?state=open")).body.items).toMatchObject([{ id, type: "salary_certificate", urgent: true, status: "open", employeeName: "worker Person" }]);
  expect([(await notes("hr")).length, (await notes("hr2")).length]).toEqual([1, 1]);

  expect((await as("hr", "post", `/staff-requests/${id}/status`, { status: "in_progress", dueOn: inDays(3) })).status).toBe(200);
  await as("worker", "post", `/self/requests/${id}/comments`, { text: "SECRET thanks" });
  expect([(await notes("hr")).length, (await notes("hr2")).length]).toEqual([2, 1]); // only whoever handles it
  await as("hr", "post", `/staff-requests/${id}/comments`, { text: "SECRET ready soon" });

  const file = (await as("hr", "post", `/staff-requests/${id}/files`, PDF)).body.id;
  expect((await as("worker", "get", `/self/requests/${id}/files/${file}`)).status).toBe(409); // not scanned yet
  await scan();
  const got = await as("worker", "get", `/self/requests/${id}/files/${file}`);
  expect([got.status, got.headers["content-type"], Buffer.compare(got.body, PDF)]).toEqual([200, "application/pdf", 0]);

  expect((await as("hr", "post", `/staff-requests/${id}/status`, { status: "done", text: "Attached." })).status).toBe(200);
  const v = (await as("worker", "get", `/self/requests/${id}`)).body;
  expect(v).toMatchObject({ status: "done", dueOn: inDays(3), assignee: expect.anything() });
  expect(v.events.map((e: { fromWorker: boolean; status: string | null; text: string | null }) => [e.fromWorker, e.status, e.text])).toEqual([
    [true, "open", "SECRET for the bank"], [false, "in_progress", null], [true, null, "SECRET thanks"], [false, null, "SECRET ready soon"], [false, "done", "Attached."],
  ]);
  expect((await notes("worker")).map((n) => n.data.status).sort()).toEqual(["done", "in_progress", "in_progress", "in_progress"]);
  expect(JSON.stringify([await notes("hr"), await notes("worker")])).not.toContain("SECRET");

  // Closed means closed, for both sides.
  expect((await as("worker", "post", `/self/requests/${id}/comments`, { text: "one more" })).body.error).toBe("request_closed");
  expect((await as("worker", "post", `/self/requests/${id}/withdraw`)).body.error).toBe("request_closed");
  expect((await as("hr", "post", `/staff-requests/${id}/status`, { status: "declined" })).body.error).toBe("request_closed");
  expect((await as("hr", "post", `/staff-requests/${id}/files`, PDF)).body.error).toBe("request_closed");
  expect((await as("hr", "get", "/staff-requests?state=closed")).body.items).toHaveLength(1);
});

test("a worker withdraws; an infected file is never served; ten files at most", async () => {
  const mine = (await as("worker", "post", "/self/requests", { type: "reimbursement", text: "Taxi", urgent: false })).body.id;
  expect((await as("worker", "post", `/self/requests/${mine}/files`, Buffer.from("MZ not a pdf"))).status).toBe(415);
  const eicar = Buffer.from(`%PDF-1.4\n${"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-"}${"STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"}\n`);
  const bad = (await as("worker", "post", `/self/requests/${mine}/files`, eicar)).body.id;
  await scan();
  expect((await as("hr", "get", `/staff-requests/${mine}`)).body.files[0]).toMatchObject({ id: bad, scanStatus: "infected", fromWorker: true });
  expect((await as("hr", "get", `/staff-requests/${mine}/files/${bad}`)).status).toBe(409);
  for (let i = 0; i < 9; i++) expect((await as("worker", "post", `/self/requests/${mine}/files`, PDF)).status).toBe(201);
  expect((await as("worker", "post", `/self/requests/${mine}/files`, PDF)).body.error).toBe("too_many_files");
  expect((await as("worker", "post", `/self/requests/${mine}/withdraw`)).status).toBe(200);
  await scan();
});

test("only HR and that worker: colleagues, other roles, other companies, agencies and the database itself", async () => {
  const file = (await as("hr", "get", `/staff-requests/${id}`)).body.files[0].id;
  for (const path of [`/self/requests/${id}`, `/self/requests/${id}/files/${file}`]) expect((await as("other", "get", path)).status).toBe(404);
  expect((await as("other", "post", `/self/requests/${id}/comments`, { text: "hi" })).status).toBe(404);
  expect((await as("other", "get", "/self/requests")).body.items).toEqual([]);
  for (const who of ["pro", "worker"] as const) for (const path of ["/staff-requests?state=open", `/staff-requests/${id}`, `/staff-requests/${id}/files/${file}`]) expect((await as(who, "get", path)).status).toBe(403);
  const a = { Authorization: `Bearer ${await tokenFor(s, "A", "hr_manager")}` };
  expect((await http.get(`/orgs/${orgId(s, "A")}/staff-requests/${id}`).set(a)).status).toBe(404);
  // The document download link cannot reach a request's file.
  expect((await as("pro", "post", `/documents/${id}/attachments/${file}/download-link`)).status).toBe(404);

  const sql = async (who: Who, q: string, params: unknown[] = [], delegation = "") =>
    withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)", [people[who], org, delegation]);
      return c.query(q, params);
    });
  const [delegation, agency] = [uuidv7(), uuidv7()]; // its own agency: other tests count the demo agency's clients
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name, cr_no) values ($1, 'agency', 'Requests Agency (sample)', $2)", [agency, `S-${agency.slice(-8)}`]);
    await c.query("insert into delegation (id, agency_org_id, client_org_id, scopes, granted_by) values ($1, $2, $3, '{documents}', $4)", [delegation, agency, org, people.hr]);
  });
  for (const q of ["select 1 from staff_request", "select 1 from staff_request_event", "select 1 from attachment where staff_request_id is not null"]) {
    expect((await sql("hr", q)).rowCount).toBeGreaterThan(0);
    expect((await sql("worker", q)).rowCount).toBeGreaterThan(0);
    expect((await sql("other", q)).rowCount).toBe(0);
    expect((await sql("hr", q, [], delegation)).rowCount).toBe(0); // an agency with access to documents
  }
  await expect(sql("worker", "update staff_request set status = 'done'")).rejects.toThrow(/row-level security/);
  await expect(sql("other", "insert into staff_request_event (id, org_id, request_id, actor_id, body) values ($1, $2, $3, $4, 'x')", [uuidv7(), org, id, people.other])).rejects.toThrow(/row-level security/);
  await expect(sql("hr", "delete from staff_request_event")).rejects.toThrow(/permission denied/);
});
