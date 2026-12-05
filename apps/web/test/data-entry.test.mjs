// M6.1 end-to-end tests: data entry, documents (reveal, edit), attachments (upload, scan, download),
// the import wizard, calendar, members, and accessibility (axe + token contrast). Runs the production
// build in front of a real API and worker on their own database, over plain HTTP.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const API_PORT = 3111;
const WEB_PORT = 3112;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = "saqrih_webtest2";
const SECRET = "web-test-only-secret-that-is-32-chars-long";
const procs = [];
let s;

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

before(async () => {
  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed();
  const shared = {
    ...process.env,
    NODE_ENV: "test",
    DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
    DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
    DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
    STORAGE_DIR: mkdtempSync(join(tmpdir(), "saqrih-webtest2-")),
    LOG_LEVEL: "silent",
  };
  procs.push(spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], { env: { ...shared, PORT: String(API_PORT), DEV_AUTH_ENABLED: "true", DEV_AUTH_SECRET: SECRET }, stdio: "ignore" }));
  // The worker too, so uploaded attachments are really scanned before they can be downloaded.
  procs.push(spawn(process.execPath, [join(root, "apps", "worker", "dist", "main.js")], { env: { ...shared, WORKER_POLL_MS: "300" }, stdio: "ignore" }));
  const nextBin = join(here, "..", "node_modules", "next", "dist", "bin", "next");
  procs.push(spawn(process.execPath, [nextBin, "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], { cwd: join(here, ".."), env: { ...process.env, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "" }, stdio: "ignore" }));
  await waitFor(`${API}/health`);
  await waitFor(`${WEB}/sign-in`);
});

after(() => {
  for (const p of procs) p.kill();
});

const org = (k) => s.orgs.find((o) => o.key === k).id;
const userOf = (k, role, nth = 0) => s.users.filter((u) => u.orgKey === k && u.roleKey === role)[nth];
async function tokenFor(userId, orgId) {
  const r = await fetch(`${API}/dev/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId, orgId, mfa: true }) });
  return (await r.json()).token;
}
const cookieFor = async (k, role, nth = 0) => `saqrih_session=${await tokenFor(userOf(k, role, nth).id, org(k))}`;
const page = (path, cookie) => fetch(`${WEB}${path}`, { headers: cookie ? { cookie } : {}, redirect: "manual" });
const html = async (path, cookie) => {
  const r = await page(path, cookie);
  return { status: r.status, body: await r.text(), headers: r.headers };
};
const post = (path, cookie, fields) =>
  fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, origin: WEB, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
const multipart = (path, cookie, fields, file) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append("file", new Blob([file.bytes], { type: file.type }), file.name);
  return fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, origin: WEB }, body: fd });
};
const locationOf = (r) => r.headers.get("location") ?? "";
async function apiCall(k, role, path, init = {}) {
  const r = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${await tokenFor(userOf(k, role).id, org(k))}`, "content-type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return r.json();
}

let employeeId = "";
let documentId = "";

test("an HR manager creates an employee and a document with forms; the number is masked until revealed", async () => {
  const c = await cookieFor("A", "hr_manager");
  const created = await post("/actions/employees/create", c, { staffNo: "A-WEB-1", fullName: "Form Created (sample)", nationality: "np", status: "active", back: "/employees/new" });
  assert.equal(created.status, 303);
  employeeId = locationOf(created).match(/^\/employees\/([0-9a-f-]{36})\?flash=saved$/)?.[1] ?? "";
  assert.ok(employeeId, locationOf(created));
  assert.ok((await html(`/employees/${employeeId}`, c)).body.includes("Form Created (sample)"));
  const dup = await post("/actions/employees/create", c, { staffNo: "a-web-1", fullName: "Dup", status: "active", back: "/employees/new" });
  assert.equal(locationOf(dup), "/employees/new?error=staff_no_taken");

  const doc = await post("/actions/documents/create", c, { typeId: "0d0c0000-0000-7000-8000-000000000002", employeeId, number: "N9988776", expiresOn: "2030-01-31", back: `/employees/${employeeId}` });
  documentId = locationOf(doc).match(/^\/documents\/([0-9a-f-]{36})/)?.[1] ?? "";
  assert.ok(documentId, locationOf(doc));
  const masked = await html(`/documents/${documentId}`, c);
  assert.ok(masked.body.includes("•••• 8776"));
  assert.ok(!masked.body.includes("N9988776"));
  // A reveal triggered from another site is ignored; a same-site one shows the number, uncached.
  const cross = await fetch(`${WEB}/documents/${documentId}?reveal=1`, { headers: { cookie: c, "sec-fetch-site": "cross-site" } });
  assert.ok(!(await cross.text()).includes("N9988776"));
  const same = await fetch(`${WEB}/documents/${documentId}?reveal=1`, { headers: { cookie: c, "sec-fetch-site": "same-origin" } });
  assert.equal(same.headers.get("cache-control"), "no-store");
  assert.ok((await same.text()).includes("N9988776"));
  // Finance can see the document but is offered no reveal (no document.number.read).
  assert.ok(!(await html(`/documents/${documentId}`, await cookieFor("A", "finance"))).body.includes("?reveal=1"));
});

test("editing a document re-plans its reminders; a stale form is refused", async () => {
  const c = await cookieFor("A", "hr_manager");
  const before = await apiCall("A", "hr_manager", `/orgs/${org("A")}/documents/${documentId}`);
  const r = await post("/actions/documents/update", c, { id: documentId, version: String(before.version), expiresOn: "2029-06-30", issuedOn: "", issuingAuthority: "MOI", back: `/documents/${documentId}` });
  assert.equal(locationOf(r), `/documents/${documentId}?flash=saved`);
  const rem = await apiCall("A", "hr_manager", `/orgs/${org("A")}/documents/${documentId}/reminders`);
  assert.ok(rem.items.some((x) => x.status === "pending" && x.expiresOn === "2029-06-30"));
  const stale = await post("/actions/documents/update", c, { id: documentId, version: String(before.version), expiresOn: "2029-07-01", back: `/documents/${documentId}` });
  assert.match(locationOf(stale), /error=version_conflict/);
});

test("attachments: upload through a form, scanned by the worker, downloaded through the web server", async () => {
  const c = await cookieFor("A", "hr_manager");
  const pdf = Buffer.from("%PDF-1.4\n% web upload test (sample)\n%%EOF\n");
  const up = await multipart("/actions/documents/attach", c, { id: documentId, back: `/documents/${documentId}` }, { bytes: pdf, type: "application/pdf", name: "scan.pdf" });
  assert.equal(locationOf(up), `/documents/${documentId}?flash=saved`);
  const wrong = await multipart("/actions/documents/attach", c, { id: documentId, back: `/documents/${documentId}` }, { bytes: Buffer.from("MZ not a pdf"), type: "application/pdf", name: "x.pdf" });
  assert.match(locationOf(wrong), /error=unsupported_file_type/);
  let link = "";
  for (let i = 0; i < 40 && !link; i += 1) {
    link = (await html(`/documents/${documentId}`, c)).body.match(/href="(\/files\/[0-9a-f-]{36}\/[0-9a-f-]{36})"/)?.[1] ?? "";
    if (!link) await new Promise((r) => setTimeout(r, 300));
  }
  assert.ok(link, "the attachment became downloadable after the scan");
  const file = await page(link, c);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(pdf));
  assert.equal((await page(link, await cookieFor("A", "finance"))).status, 403); // no document.file.read
  assert.equal((await page(link, await cookieFor("B", "company_admin"))).status, 404); // other organisation
});

test("import wizard: upload, pre-filled column matching, preview, confirmed import, undo", async () => {
  const c = await cookieFor("A", "hr_manager");
  const csv = "Employee ID,Name,Designation,Date of Joining\nA-WIZ-1,Wizard One (sample),Driver,15/03/2024\nA-WIZ-2,Wizard Two (sample),Cleaner,02/04/2024\nA-WIZ-3,,Driver,31/02/2024\n";
  const up = await multipart("/actions/imports/upload", c, { back: "/imports" }, { bytes: Buffer.from(csv), type: "text/csv", name: "wizard.csv" });
  const id = locationOf(up).match(/^\/imports\/([0-9a-f-]{36})/)?.[1];
  assert.ok(id, locationOf(up));
  const step1 = await html(`/imports/${id}`, c);
  // The suggested mapping is pre-selected: staff number from "Employee ID" (column 0).
  assert.match(step1.body, /<select name="col_staffNo">(?:(?!<\/select>).)*<option value="0" selected=""/s);
  const fields = { id, back: `/imports/${id}`, col_staffNo: "0", col_fullName: "1", col_jobTitle: "2", col_joinedOn: "3", onExisting: "skip", dateFormat: "" };
  assert.equal(locationOf(await post("/actions/imports/preview", c, fields)), `/imports/${id}?flash=saved`);
  const step2 = await html(`/imports/${id}`, c);
  assert.match(step2.body, /<li>2<!-- --> <!-- -->to create<\/li>/);
  assert.match(step2.body, /href="\/imports\/[0-9a-f-]{36}\/errors\.csv"/);
  const commit = (extra) => post("/actions/imports/commit", c, { id, create: "2", update: "0", back: `/imports/${id}`, ...extra });
  assert.match(locationOf(await commit({})), /error=confirm_required/); // no confirmation box: nothing imported
  assert.match(locationOf(await commit({ confirm: "true" })), /error=has_errors/); // partial import needs the explicit choice
  assert.equal(locationOf(await commit({ confirm: "true", allowErrors: "true" })), `/imports/${id}?flash=saved`);
  const list = await html("/employees?q=A-WIZ", c);
  assert.ok(list.body.includes("Wizard One (sample)") && list.body.includes("Wizard Two (sample)"));
  assert.match(await (await page(`/imports/${id}/errors.csv`, c)).text(), /required/);
  assert.equal(locationOf(await post("/actions/imports/rollback", c, { id, back: `/imports/${id}` })), `/imports/${id}?flash=saved`);
  assert.ok(!(await html("/employees?q=A-WIZ", c)).body.includes("Wizard One"));
});

test("calendar lists expiries by day; members can be invited with roles that fit the organisation", async () => {
  const c = await cookieFor("A", "company_admin");
  assert.match((await html("/calendar", c)).body, /<h2><time dateTime="\d{4}-\d{2}-\d{2}">/);
  assert.equal((await html("/calendar?from=2030-01-01", c)).status, 200);
  const members = await html("/settings/members", c);
  assert.ok(members.body.includes('value="hr_manager"'));
  assert.ok(!members.body.includes('value="agency_owner"')); // a company cannot have agency roles
  assert.ok(members.body.includes(">PRO officer</option>"), "role names are labels, not raw keys");
  const r = await post("/actions/members/invite", c, { email: "web.invite@sample.test", roleKey: "pro_officer", back: "/settings/members" });
  assert.equal(locationOf(r), "/settings/members?flash=saved");
  const list = (await html("/settings/members", c)).body;
  assert.ok(list.includes("web.invite@sample.test (invited, not joined yet)"));
  const id = /Cancel invitation: web\.invite@sample\.test/.test(list) && /name="id" value="([^"]+)"(?=(?:(?!name="id")[\s\S])*Cancel invitation: web\.invite@)/.exec(list)[1];
  assert.equal(locationOf(await post("/actions/members/resend", c, { id, back: "/settings/members" })), "/settings/members?error=recently_sent");
  assert.equal(locationOf(await post("/actions/members/cancel", c, { id, back: "/settings/members" })), "/settings/members?flash=saved");
  assert.ok(!(await html("/settings/members", c)).body.includes("web.invite@sample.test"));
  // M9.4: remove a colleague's access, then restore it; change a role. Never offered for yourself.
  const body = (await html("/settings/members", c)).body;
  const me = userOf("A", "company_admin");
  assert.ok(!body.includes(`Remove access: ${me.name}`));
  const mid = /name="id" value="([^"]+)"(?:(?!name="id")[\s\S])*Remove access: /.exec(body)[1];
  for (const [action, extra] of [["suspend", {}], ["restore", {}]]) {
    assert.equal(locationOf(await post(`/actions/members/${action}`, c, { id: mid, ...extra, back: "/settings/members" })), "/settings/members?flash=saved");
    assert.equal((await html("/settings/members", c)).body.includes("Restore access: "), action === "suspend");
  }
  const rid = /name="id" value="([^"]+)"(?:(?!name="id")[\s\S])*value="auditor" selected(?:(?!name="id")[\s\S])*Change role: /.exec(body)[1];
  assert.equal(locationOf(await post("/actions/members/role", c, { id: rid, roleKey: "auditor", back: "/settings/members" })), "/settings/members?flash=saved");
});

test("accessibility: axe finds no violations on the main pages", async () => {
  const { JSDOM } = await import("jsdom");
  const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const admin = await cookieFor("A", "company_admin");
  const cs = await apiCall("A", "pro_officer", `/orgs/${org("A")}/cases`, { method: "POST", body: { title: "A11y case", serviceType: "other" } });
  const pages = ["/sign-in", "/home", "/employees", `/employees/${employeeId}`, "/documents", `/documents/${documentId}`, "/cases", `/cases/${cs.id}`, "/reports/overdue", "/calendar", "/imports", "/settings/members"];
  for (const p of pages) {
    const { body } = await html(p, p === "/sign-in" ? undefined : admin);
    const dom = new JSDOM(body, { runScripts: "outside-only", pretendToBeVisual: true });
    dom.window.eval(axeSource);
    // Colour contrast needs real layout, which jsdom lacks; it is checked from the design tokens below.
    const result = await dom.window.axe.run(dom.window.document, { rules: { "color-contrast": { enabled: false } } });
    // Array.from: the result lives in jsdom's realm; compare as a plain Node array.
    assert.deepEqual([p, Array.from(result.violations, (v) => `${v.id} (${v.nodes.length})`)], [p, []]);
    dom.window.close();
  }
});

test("design tokens meet WCAG AA text contrast (4.5:1), sage only for large text and icons (3:1)", () => {
  const css = readFileSync(join(here, "..", "src", "app", "globals.css"), "utf8");
  const token = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  for (const name of ["forest", "sage-strong", "expired", "due", "ok"]) {
    assert.ok(token(name), name);
    assert.ok(ratio(token(name), "#ffffff") >= 4.5, `${name} on white: ${ratio(token(name), "#ffffff").toFixed(2)}`);
  }
  assert.ok(ratio("#ffffff", token("forest")) >= 4.5, "white on forest (buttons, header)");
  assert.ok(ratio(token("forest"), token("lime")) >= 4.5, "forest on lime");
  assert.ok(ratio(token("sage-strong"), token("ground")) >= 4.5, "secondary and help text on the page background");
  assert.ok(ratio(token("sage"), "#ffffff") >= 3, "sage: icons and large text only");
});

test("payroll: HR enters salaries and a month, finance approves and downloads the WPS file, others see nothing", async () => {
  const hr = await cookieFor("A", "hr_manager");
  const finance = await cookieFor("A", "finance");
  const created = await post("/actions/employees/create", hr, { staffNo: "A-PAY-1", fullName: "Payroll Person", status: "active", back: "/employees/new" });
  const id = locationOf(created).match(/[0-9a-f-]{36}/)[0];
  await post("/actions/documents/create", hr, { typeId: "0d0c0000-0000-7000-8000-000000000001", employeeId: id, number: "29912345678", back: `/employees/${id}` });
  const salary = { id, basic: "4000", housing: "1000.50", food: "0", transport: "0", bank: "QNB", back: `/employees/${id}` };
  assert.equal(locationOf(await post("/actions/payroll/pay", hr, salary)), `/employees/${id}?error=invalid_body`); // no account yet
  assert.equal(locationOf(await post("/actions/payroll/pay", hr, { ...salary, account: "0012345678" })), `/employees/${id}?flash=saved`);
  const person = (await html(`/employees/${id}`, hr)).body;
  assert.ok(person.includes("5000.50") && person.includes("•••• 5678") && !person.includes("0012345678"));
  assert.ok(!(await html(`/employees/${id}`, await cookieFor("A", "pro_officer"))).body.includes("5000.50"));

  await post("/actions/payroll/employer", hr, { employerEid: "12345678", payerEid: "12345678", payerBank: "QNB", payerIban: "QA50QNBA000000000000000900100", back: "/payroll" });
  const started = locationOf(await post("/actions/payroll/create", hr, { month: "2026-11", back: "/payroll" }));
  const path = started.match(/^\/payroll\/[0-9a-f-]{36}/)[0];
  const draft = (await html(`${path}?edit=${id}`, hr)).body;
  assert.ok(draft.includes("not in this payroll"), "the seeded employees have no salary details");
  const line = { id: path.slice(9), employeeId: id, included: "true", days: "30", basic: "4000", housing: "1000.50", food: "", transport: "", overtime: "", overtimeHours: "", otherIncome: "", deductions: "100", deductionCode: "", back: path };
  await post("/actions/payroll/line", hr, line);
  assert.ok((await html(path, finance)).body.includes("choose a reason for the deduction"));
  await post("/actions/payroll/line", hr, { ...line, deductionCode: "04" });
  const ready = (await html(path, finance)).body;
  const fingerprint = ready.match(/name="fingerprint" value="([^"]+)"/)?.[1];
  assert.ok(fingerprint, "finance is offered the approval");
  assert.ok(!(await html(path, hr)).body.includes('name="fingerprint"'));
  assert.equal(locationOf(await post("/actions/payroll/approve", finance, { id: path.slice(9), fingerprint, back: path })), `${path}?flash=saved`);
  const file = await page(`/files${path}`, finance);
  assert.match(file.headers.get("content-disposition"), /SIF_12345678_QNB_\d{8}_\d{4}\.csv/);
  assert.match(await file.text(), /000001,29912345678,,Payroll Person,QNB,0012345678,M,30,4900\.50,/);
  assert.equal((await page(`/files${path}`, hr)).status, 403);
  assert.equal((await page(`/files${path}`, await cookieFor("B", "finance"))).status, 404);
  assert.ok((await html(path, finance)).body.includes("downloaded"));

  // M11.2: publish payslips, and import salaries from the sheet.
  assert.equal(locationOf(await post("/actions/payroll/publish", finance, { id: path.slice(9), back: path })), `${path}?flash=saved`);
  assert.ok((await html(path, finance)).body.includes("Workers can see their payslips."));
  const sheet = await (await page("/files/salaries", hr)).text();
  assert.match(sheet, /A-PAY-1,Payroll Person,4000,1000\.5,0,0,/);
  const send = (text) => multipart("/actions/payroll/salaries", hr, { back: "/payroll" }, { bytes: text, type: "text/csv", name: "salaries.csv" });
  const wrong = locationOf(await send("Staff No,Basic,Housing,Food,Transport,IBAN\nA-PAY-1,abc,,,,\nNOPE,1,,,,\n"));
  assert.equal(wrong, "/payroll?rows=2.amount-3.staff_no&error=salary_rows");
  const shown = (await html(wrong, hr)).body.replace(/<!-- -->/g, "");
  assert.ok(shown.includes("Nothing was saved") && shown.includes("Row 3: no employee has this staff number."));
  assert.equal(locationOf(await send(sheet.replace("4000,1000.5", "4200,1000.5"))), "/payroll?salaries=1&flash=saved");
});
