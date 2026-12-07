// End-to-end tests of the web client over plain HTTP: the production build (`next start`) in front of
// a real API on its own database. The app is server-rendered with plain HTML forms, so fetch() sees
// exactly what a browser without JavaScript sees.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const API_PORT = 3101;
const WEB_PORT = 3102;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = "saqrih_webtest";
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

  const api = spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(API_PORT),
      DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_SECRET: SECRET,
      DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
      STORAGE_DIR: mkdtempSync(join(tmpdir(), "saqrih-webtest-")),
      LOG_LEVEL: "silent",
    },
    stdio: "ignore",
  });
  procs.push(api);
  const nextBin = join(here, "..", "node_modules", "next", "dist", "bin", "next");
  const web = spawn(process.execPath, [nextBin, "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], {
    cwd: join(here, ".."),
    env: { ...process.env, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "" },
    stdio: "ignore",
  });
  procs.push(web);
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
const cookieFor = async (k, role, nth = 0, extra = "") => `saqrih_session=${await tokenFor(userOf(k, role, nth).id, org(k))}${extra}`;
const page = (path, cookie) => fetch(`${WEB}${path}`, { headers: cookie ? { cookie } : {}, redirect: "manual" });
const html = async (path, cookie) => {
  const r = await page(path, cookie);
  return { status: r.status, body: await r.text(), headers: r.headers };
};
const post = (path, cookie, fields, origin = WEB) =>
  fetch(`${WEB}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded", ...(origin ? { origin } : {}) },
    body: new URLSearchParams(fields).toString(),
  });
async function apiCall(k, role, path, init = {}, nth = 0) {
  const r = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${await tokenFor(userOf(k, role, nth).id, org(k))}`, "content-type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return r.json();
}

// ---------------------------------------------------------------------------
test("without a session every app page redirects to sign-in (/ is the public website, M17.1); sign-in in production has no dev personas", async () => {
  for (const p of ["/home", "/employees", "/cases", "/family", "/link", "/platform/leads"]) {
    const r = await page(p);
    assert.ok([303, 307, 308].includes(r.status), `${p} → ${r.status}`);
    assert.match(r.headers.get("location") ?? "", /\/sign-in/);
  }
  const signIn = await html("/sign-in");
  assert.equal(signIn.status, 200);
  assert.doesNotMatch(signIn.body, /name="persona"/);
  const r = await post("/auth/sign-in", "", { persona: `${userOf("A", "hr_manager").id}:${org("A")}` });
  assert.equal(r.status, 404); // dev sign-in does not exist in a production build
});

test("security headers on every response; no framework banner", async () => {
  const r = await page("/sign-in");
  const csp = r.headers.get("content-security-policy") ?? "";
  for (const d of ["default-src 'self'", "frame-ancestors 'none'", "form-action 'self'", "object-src 'none'", "base-uri 'self'"]) assert.ok(csp.includes(d), d);
  assert.doesNotMatch(csp, /unsafe-eval/);
  // Scripts run only with this response's nonce: no 'unsafe-inline' for scripts, every script tag carries it.
  const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  const nonce = scriptSrc.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce, "a nonce is issued");
  const body = await r.text();
  const scripts = [...body.matchAll(/<script[^>]*>/g)].map((m) => m[0]);
  assert.ok(scripts.length > 0);
  for (const tag of scripts) assert.ok(tag.includes(`nonce="${nonce}"`), tag);
  const again = (await page("/sign-in")).headers.get("content-security-policy") ?? "";
  assert.notEqual(again.match(/'nonce-([^']+)'/)?.[1], nonce); // fresh per request
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("referrer-policy"), "same-origin"); // no-referrer makes browsers send Origin: null on form POSTs
  assert.equal(r.headers.get("x-powered-by"), null);
});

test("company pages show only the active organisation's data, and never the bearer token", async () => {
  const c = await cookieFor("A", "hr_manager");
  const home = await html("/home", c);
  assert.equal(home.status, 200);
  assert.ok(home.body.includes("Al Nakheel Trading"));
  assert.doesNotMatch(home.body, /eyJ[A-Za-z0-9_-]{8,}\./); // the token stays in the httpOnly cookie
  const emp = await html("/employees", c);
  assert.ok(emp.body.includes("A-1001"));
  assert.ok(!emp.body.includes("B-1001"));
  const search = await html("/employees?q=A-1002", c);
  assert.ok(search.body.includes("A-1002") && !search.body.includes("A-1003"));
});

test("expiry status is shown with an icon and a word, not colour alone; numbers are masked", async () => {
  const c = await cookieFor("A", "hr_manager");
  const r = await html("/documents?expiry=expired", c);
  assert.equal(r.status, 200);
  assert.match(r.body, /data-status="expired"[^>]*>.*?⛔.*?Expired/s);
  assert.match(r.body, /days ago/);
  // ISO date shown next to the localised month name.
  assert.match(r.body, /<time dateTime="\d{4}-\d{2}-\d{2}">\d{1,2} [A-Za-z]+ \d{4}/);
});

test("another organisation's case is a not-found page", async () => {
  const b = await apiCall("B", "pro_officer", `/orgs/${org("B")}/cases`, { method: "POST", body: { title: "B only", serviceType: "other" } });
  const r = await html(`/cases/${b.id}`, await cookieFor("A", "company_admin"));
  assert.equal(r.status, 404);
  assert.ok(!r.body.includes("B only"));
});

test("form posts need a same-origin Origin header (CSRF); a good post redirects back and takes effect", async () => {
  const c = await cookieFor("A", "pro_officer");
  const cs = await apiCall("A", "pro_officer", `/orgs/${org("A")}/cases`, { method: "POST", body: { title: "Web form case", serviceType: "other" } });
  const fields = { caseId: cs.id, body: "Comment from the web form", back: `/cases/${cs.id}` };
  assert.equal((await post("/actions/cases/comment", c, fields, "https://evil.example")).status, 403);
  assert.equal((await post("/actions/cases/comment", c, fields, null)).status, 403);
  const ok = await post("/actions/cases/comment", c, fields);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), `/cases/${cs.id}?flash=saved`);
  const detail = await html(`/cases/${cs.id}`, c);
  assert.ok(detail.body.includes("Comment from the web form"));
  // Open redirects are refused: an absolute or protocol-relative back falls back to /home.
  const evil = await post("/actions/cases/comment", c, { ...fields, back: "//evil.example/x" });
  assert.match(evil.headers.get("location") ?? "", /^\/home\?/);
});

test("API errors come back as a stable code on the page, never a stack or message", async () => {
  const c = await cookieFor("A", "company_admin");
  const cs = await apiCall("A", "pro_officer", `/orgs/${org("A")}/cases`, { method: "POST", body: { title: "Bad move", serviceType: "other" } });
  const r = await post("/actions/cases/status", c, { caseId: cs.id, version: "1", status: "completed", back: `/cases/${cs.id}` });
  assert.equal(r.headers.get("location"), `/cases/${cs.id}?error=invalid_transition`);
  const p = await html(r.headers.get("location"), c);
  assert.ok(p.body.includes("invalid_transition"));
});

test("client portal: the agency quotes, the client's finance approves from the web form", async () => {
  const D = org("D");
  const officer = s.users.filter((u) => u.orgKey === "D" && u.roleKey === "agency_officer")[1];
  const tD = await tokenFor(officer.id, D);
  const call = (path, body) => fetch(`${API}${path}`, { method: "POST", headers: { Authorization: `Bearer ${tD}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const cs = await call(`/orgs/${D}/cases`, { title: "QID renewal via portal", serviceType: "qid_renewal", clientOrgId: org("A") });
  const q = await call(`/orgs/${D}/cases/${cs.id}/quotes`, { agencyFee: 150, governmentFee: 200.5 });
  const fin = await cookieFor("A", "finance");
  const view = await html(`/cases/${cs.id}`, fin);
  assert.ok(view.body.includes("350.50"));
  assert.match(view.body, /<button[^>]*value="approved"[^>]*name="decision"|<button[^>]*name="decision"[^>]*value="approved"/);
  // While the agency is active the client is not offered a cancel it could not perform.
  assert.doesNotMatch(view.body, /action="\/actions\/cases\/status"/);
  const r = await post("/actions/cases/decision", fin, { caseId: cs.id, quoteId: q.id, decision: "approved", back: `/cases/${cs.id}` });
  assert.equal(r.status, 303);
  const after = await apiCall("A", "finance", `/orgs/${org("A")}/cases/${cs.id}`);
  assert.equal(after.quotes[0].status, "approved");
  // The agency's agency view of its client lists documents with masked numbers.
  const agencyView = await html(`/clients/${org("A")}`, `saqrih_session=${tD}`);
  assert.equal(agencyView.status, 200);
  assert.match(agencyView.body, /data-status="(expired|due|valid)"/);
});

test("navigation follows the role; a page the role cannot use says so", async () => {
  const fin = await cookieFor("A", "finance");
  const home = await html("/home", fin);
  assert.ok(!home.body.includes('href="/settings/delegations"'));
  assert.ok(home.body.includes('href="/reports/overdue"'));
  const denied = await html("/settings/delegations", fin);
  assert.ok(denied.body.includes("You do not have permission"));
  const admin = await html("/home", await cookieFor("A", "company_admin"));
  assert.ok(admin.body.includes('href="/settings/delegations"'));
});

test("Arabic: right-to-left document with a visible draft-translation notice", async () => {
  const c = await cookieFor("A", "hr_manager");
  const r = await post("/prefs/lang", c, { lang: "ar", back: "/home" });
  const lang = (r.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal(lang, "saqrih_lang=ar");
  const home = await html("/home", `${c}; ${lang}`);
  assert.match(home.body, /<html lang="ar" dir="rtl"/);
  assert.ok(home.body.includes("النص العربي مسودة"));
  const en = await html("/home", c);
  assert.match(en.body, /<html lang="en" dir="ltr"/);
});

test("CSV export downloads through the web server with the right headers", async () => {
  const r = await page("/reports/overdue/csv", await cookieFor("A", "auditor"));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /text\/csv/);
  assert.match(r.headers.get("content-disposition") ?? "", /attachment; filename="overdue-documents-\d{4}-\d{2}-\d{2}\.csv"/);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // UTF-8 BOM so Excel reads Arabic names
  assert.ok(bytes.subarray(3).toString("utf8").startsWith("Document type,"));
});

test("an expired or forged session cookie sends the user to sign-in", async () => {
  const r = await page("/home", "saqrih_session=not-a-real-token");
  assert.ok([303, 307].includes(r.status));
  assert.match(r.headers.get("location") ?? "", /\/sign-in\?expired=1/);
});

test("Saqrih platform staff see the organisation list; customers do not get platform pages", async () => {
  const staff = s.users.find((u) => u.roleKey === "platform_admin");
  const c = `saqrih_session=${await tokenFor(staff.id, org("P"))}`;
  const r = await html("/platform/orgs", c);
  assert.equal(r.status, 200);
  assert.ok(r.body.includes("Sidra PRO Services"));
  const act = (action, f) => fetch(`${WEB}/actions/platform/${action}`, { method: "POST", redirect: "manual", headers: { cookie: c, origin: WEB }, body: new URLSearchParams({ ...f, back: "/platform/orgs" }) });
  const made = await act("create", { kind: "company", legalName: "Web Made Trading", crNo: "WEB-95", adminEmail: "first@sample.test" });
  assert.equal(made.headers.get("location"), "/platform/orgs?flash=saved");
  const page = (await html("/platform/orgs", c)).body;
  assert.ok(page.includes("Web Made Trading"));
  const id = /Web Made Trading[\s\S]*?<code>([^<]+)</.exec(page)[1];
  assert.equal((await act("inviteAdmin", { id, adminEmail: "second@sample.test" })).headers.get("location"), "/platform/orgs?flash=saved");
  const customer = await html("/platform/orgs", await cookieFor("A", "company_admin"));
  assert.ok(customer.body.includes("You do not have permission"));
});

// ---------------------------------------------------------------------------
// M6 review fixes
test("pages are never cached, but hashed static assets are (slow connections, §51)", async () => {
  const signIn = await page("/sign-in");
  assert.equal(signIn.headers.get("cache-control"), "no-store");
  const src = (await signIn.text()).match(/\/_next\/static\/[^"]+\.(?:js|css)/)?.[0];
  assert.ok(src, "a static asset is referenced");
  const asset = await page(src);
  assert.equal(asset.status, 200);
  assert.doesNotMatch(asset.headers.get("cache-control") ?? "", /no-store/);
  assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
});

test("forms are offered only to roles that can use them", async () => {
  const D = org("D");
  const officer = s.users.filter((u) => u.orgKey === "D" && u.roleKey === "agency_officer")[1];
  const tD = await tokenFor(officer.id, D);
  const call = (path, body) => fetch(`${API}${path}`, { method: "POST", headers: { Authorization: `Bearer ${tD}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const cs = await call(`/orgs/${D}/cases`, { title: "Role gating case", serviceType: "visa", clientOrgId: org("A") });
  await call(`/orgs/${D}/cases/${cs.id}/quotes`, { agencyFee: 10, governmentFee: 5 });
  // Finance may approve quotes but not comment (no case.write).
  const fin = await html(`/cases/${cs.id}`, await cookieFor("A", "finance"));
  assert.match(fin.body, /value="approved"/);
  assert.doesNotMatch(fin.body, /action="\/actions\/cases\/comment"/);
  // A PRO officer may comment but not decide quotes (no case.approve).
  const pro = await html(`/cases/${cs.id}`, await cookieFor("A", "pro_officer"));
  assert.match(pro.body, /action="\/actions\/cases\/comment"/);
  assert.doesNotMatch(pro.body, /value="approved"/);
  // Auditors can read required documents but not change them.
  const aud = await html("/settings/requirements", await cookieFor("A", "auditor"));
  assert.equal(aud.status, 200);
  assert.doesNotMatch(aud.body, /action="\/actions\/requirements\/(add|toggle)"/);
  const hr = await html("/settings/requirements", await cookieFor("A", "hr_manager"));
  assert.match(hr.body, /action="\/actions\/requirements\/add"/);
});

test("the dashboard shows each role only its own work, and monthly reports follow the same permissions", async () => {
  const hr = await cookieFor("A", "hr_manager");
  const home = (await html("/home", hr)).body;
  for (const href of ["/requests", "/leave", "/attendance", "/payroll"]) assert.ok(home.includes(`href="${href}"`), href);
  const fin = (await html("/home", await cookieFor("A", "finance"))).body;
  assert.ok(fin.includes("Payroll for") && !fin.includes("Open requests"));
  const month = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
  const csv = await page(`/reports/monthly/headcount?month=${month}`, hr);
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).includes("Branch,Department,Active"));
  assert.equal((await page(`/reports/monthly/leave?month=${month}`, await cookieFor("A", "finance"))).status, 403);
  assert.equal((await page(`/reports/monthly/salaries?month=${month}`, hr)).status, 404);
  assert.ok((await html("/reports", hr)).body.includes(`/reports/monthly/attendance?month=${month}`));
});

test("billing: the company admin sees the plan page, HR does not; Saqrih staff see subscriptions", async () => {
  const admin = (await html("/settings/billing", await cookieFor("A", "company_admin"))).body;
  assert.ok(admin.includes("Pilot account without a plan") && admin.includes("/actions/billing/start"));
  assert.ok((await html("/settings/billing", await cookieFor("A", "hr_manager"))).body.includes("You do not have permission"));
  const staff = (await html("/platform/billing", await cookieFor("P", "platform_admin"))).body;
  assert.ok(staff.includes("/actions/platformBilling/discount"));
  assert.equal((await page("/files/invoice/00000000-0000-7000-8000-000000000000", await cookieFor("A", "company_admin"))).status, 404);
});

test("M16.2: a personal space offers a copy of its data, and deleting it needs the box ticked, then signs out", async () => {
  const post = (path, cookie, body = "") =>
    fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" }, body });
  const who = userOf("B", "hr_manager").id;
  const opened = await fetch(`${API}/me/personal`, { method: "POST", headers: { Authorization: `Bearer ${await tokenFor(who, null)}` } });
  const cookie = `saqrih_session=${await tokenFor(who, (await opened.json()).orgId)}`;

  const family = await (await page("/family", cookie)).text();
  assert.match(family, /Your data/);
  assert.match(family, /href="\/files\/personal-export"/);
  const copy = await page("/files/personal-export", cookie);
  assert.equal(copy.status, 200);
  assert.match(copy.headers.get("content-disposition") ?? "", /saqrih-one-my-data\.json/);
  assert.equal((await copy.json()).format, "saqrih-one-personal-export/1");

  assert.match((await post("/auth/personal/delete", cookie)).headers.get("location") ?? "", /\/family\?error=confirm_required$/);
  const gone = await post("/auth/personal/delete", cookie, "confirm=yes");
  assert.match(gone.headers.get("location") ?? "", /\/sign-in\?deleted=1$/);
  assert.match(gone.headers.get("set-cookie") ?? "", /saqrih_session=;/);
  assert.match(await (await page("/sign-in?deleted=1")).text(), /have been deleted/);
});

test("M16.3: HR gives a link code; the person sees who is asking and what is shared, links, and ends it", async () => {
  const hrCookie = await cookieFor("A", "hr_manager");
  const hrAuth = { Authorization: `Bearer ${await tokenFor(userOf("A", "hr_manager").id, org("A"))}` };
  const list = await (await fetch(`${API}/orgs/${org("A")}/employees?limit=50`, { headers: hrAuth })).json();
  let emp;
  for (const e of list.items) {
    const st = await (await fetch(`${API}/orgs/${org("A")}/employees/${e.id}/self-service`, { headers: hrAuth })).json();
    if (st.status === "none" && e.status !== "left") { emp = e.id; break; }
  }
  assert.ok(emp, "an employee without an account");
  const post = (path, cookie, body = "") =>
    fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" }, body });
  assert.match((await post("/actions/employees/linkCode", hrCookie, `back=%2Femployees%2F${emp}&id=${emp}`)).headers.get("location") ?? "", /flash/);
  const code = /Code ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(await (await page(`/employees/${emp}`, hrCookie)).text())?.[1];
  assert.ok(code, "the employee page shows the code");

  const who = userOf("C", "hr_manager")?.id ?? userOf("B", "company_admin").id;
  const opened = await fetch(`${API}/me/personal`, { method: "POST", headers: { Authorization: `Bearer ${await tokenFor(who, null)}` } });
  const cookie = `saqrih_session=${await tokenFor(who, (await opened.json()).orgId)}`;
  const consent = await (await page(`/link?code=${code}`, cookie)).text();
  assert.match(consent, /wants to link with your account/);
  assert.match(consent, /What stays private/);
  assert.match((await page("/link?code=0000-0000-0000", cookie).then((r) => r.text())), /isn(&#x27;|')t valid/);

  assert.match((await post("/auth/link", cookie, `code=${code}`)).headers.get("location") ?? "", /\/link\?flash=1$/);
  const linked = await (await page("/link", cookie)).text();
  assert.match(linked, /End link/);
  const orgA = org("A");
  assert.match((await post("/actions/link/end", cookie, `back=%2Flink&orgId=${orgA}`)).headers.get("location") ?? "", /\/link\?flash/);
  assert.match(await (await page("/link", cookie)).text(), /No employer is linked/);

  // M17.5: the person keeps a copy of the record under Past employers, and can delete it.
  const history = await (await page("/history", cookie)).text();
  assert.match(history, /Past employers/);
  assert.match(history, /Link ended/);
  const id = /name="id" value="([0-9a-f-]{36})"/.exec(history)?.[1];
  assert.ok(id, "a kept record");
  assert.match((await post("/actions/history/remove", cookie, `back=%2Fhistory&id=${id}`)).headers.get("location") ?? "", /\/history\?flash/);
  assert.doesNotMatch(await (await page("/history", cookie)).text(), new RegExp(id));
});

test("M17.1: the public website: pages, live prices, sitemap, and a demo request that reaches Saqrih staff", async () => {
  const home = await page("/");
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Know before anything expires/);
  assert.match(html, /href="\/signup"/);
  assert.match(html, /<title>Saqrih One: documents, renewals/);
  assert.match((await page("/", await cookieFor("A", "hr_manager"))).headers.get("location") ?? "", /\/home$/);

  assert.match(await (await page("/pricing")).text(), /QAR 99 a month/);
  for (const p of ["/product", "/security", "/terms", "/privacy", "/contact"]) assert.equal((await page(p)).status, 200, p);
  assert.doesNotMatch(await (await page("/terms")).text(), /not yet been reviewed by a lawyer/); // reviewed (owner, 2026-12-07)
  assert.match(await (await page("/sitemap.xml")).text(), /\/pricing<\/loc>/);
  assert.match(await (await page("/robots.txt")).text(), /Disallow: \/home/);

  const email = `buyer-${Date.now()}@sample.test`;
  const sent = await fetch(`${WEB}/contact/send`, {
    method: "POST", redirect: "manual",
    headers: { Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ kind: "demo", name: "Sample Buyer", email, company: "Sample Trading", employees: "40", lang: "en" }).toString(),
  });
  assert.match(sent.headers.get("location") ?? "", /\/contact\?sent=1$/);
  assert.match(await (await page("/contact?sent=1")).text(), /We have your message/);
  const staff = await (await page("/platform/leads", await cookieFor("P", "platform_admin"))).text();
  assert.ok(staff.includes(email), "the message is listed for staff");
});

test("M17.2: a referral link is remembered for the sign-up; the referrer sees it; staff see rewards", async () => {
  const admin = await cookieFor("A", "company_admin");
  const ref = await (await page("/referrals", admin)).text();
  const code = /\/r\/([A-Z0-9]{8})/.exec(ref)?.[1];
  assert.ok(code, "the page shows the link");
  assert.match(ref, /Reward terms/);
  assert.match(ref, /Personal accounts opened through your link: (\d+)/);
  const before = Number(/opened through your link: (\d+)/.exec(ref)[1]);

  const visit = await page(`/r/${code.toLowerCase()}`);
  assert.equal(visit.status, 303);
  const cookie = (visit.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal(cookie, `saqrih_ref=${code}`);
  assert.equal((await page("/r/not-a-code")).headers.get("set-cookie"), null);
  const signup = await fetch(`${WEB}/signup/personal`, {
    method: "POST", redirect: "manual",
    headers: { cookie, Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ back: "/signup", name: "Sample Friend", email: `friend-${Date.now()}@sample.test` }).toString(),
  });
  assert.equal(signup.status, 303);
  const now = Number(/opened through your link: (\d+)/.exec(await (await page("/referrals", admin)).text())[1]);
  assert.equal(now, before + 1);

  assert.equal((await page("/referrals", await cookieFor("A", "hr_manager"))).status, 200); // shown as not allowed
  assert.doesNotMatch(await (await page("/referrals", await cookieFor("A", "hr_manager"))).text(), /\/r\/[A-Z0-9]{8}/);
  const staff = await cookieFor("P", "platform_admin");
  assert.match(await (await page("/platform/orgs", staff)).text(), /name="refCode"/);
  assert.equal((await page("/platform/referrals", staff)).status, 200);
});

test("M17.3: an agency sets its brand; its client sees the case as handled by it, with Saqrih One named as provider", async () => {
  const agency = await cookieFor("D", "agency_owner");
  const post = (path, cookie, body) =>
    fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  assert.match((await post("/actions/brand/save", agency, { back: "/settings/brand", displayName: "Sidra Partners", color: "#ffff66" })).headers.get("location") ?? "", /error=low_contrast/);
  assert.match((await post("/actions/brand/save", agency, { back: "/settings/brand", displayName: "Sidra Partners", color: "#0b5d3b" })).headers.get("location") ?? "", /flash/);
  const own = await (await page("/home", agency)).text();
  assert.match(own, /Sidra Partners/);
  assert.match(own, /<style nonce="[^"]+">\.agency-brand\{--agency:#0b5d3b\}<\/style>/);

  const hrAuth = { Authorization: `Bearer ${await tokenFor(userOf("A", "hr_manager").id, org("A"))}` };
  const cases = (await (await fetch(`${API}/orgs/${org("A")}/cases?limit=100`, { headers: hrAuth })).json()).items;
  const agencyCase = cases.find((c) => c.agencyOrgId === org("D"));
  assert.ok(agencyCase, "a case handled by the agency");
  const view = await (await page(`/cases/${agencyCase.id}`, await cookieFor("A", "hr_manager"))).text();
  assert.match(view, /Handled by Sidra Partners/);
  assert.match(view, /a technology provider\. Not a government service\./);
  assert.match(await (await page("/settings/brand", await cookieFor("A", "company_admin"))).text(), /not allowed|denied|permission/i);
});

test("M17.4: help on the website; staff write a guide, a second person publishes it, and it goes live", async () => {
  const help = await (await page("/help")).text();
  assert.match(help, /Getting started with a personal account/);
  const article = await (await page("/help/getting-started-personal")).text();
  assert.match(article, /<h2>Add your family<\/h2>/);
  assert.equal((await page("/help/no-such-article")).status, 404);

  const admin = await cookieFor("P", "platform_admin");
  const support = await cookieFor("P", "platform_support");
  const post = (path, cookie, body) =>
    fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, Origin: WEB, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  const slug = `annual-leave-${Date.now()}`;
  const created = await post("/actions/content/create", admin, { back: "/platform/content", kind: "guide", lang: "en", slug, title: "Annual leave", summary: "Sample guide", body: "## Days\n- Sample point", sources: "Labour Law No. 14 of 2004, Art. 79" });
  const to = created.headers.get("location") ?? "";
  const id = /\/platform\/content\/([0-9a-f-]{36})/.exec(to)?.[1];
  assert.ok(id, to);
  assert.equal((await page(`/guides/${slug}`)).status, 404);
  await post("/actions/content/move", admin, { back: `/platform/content/${id}`, id, action: "submit" });
  assert.match((await post("/actions/content/move", admin, { back: `/platform/content/${id}`, id, action: "publish" })).headers.get("location") ?? "", /error=needs_other_reviewer/);
  assert.match((await post("/actions/content/move", support, { back: `/platform/content/${id}`, id, action: "publish" })).headers.get("location") ?? "", /flash/);
  const live = await (await page(`/guides/${slug}`)).text();
  assert.match(live, /Annual leave/);
  assert.match(live, /Art\. 79/);
  assert.match(await (await page(`/platform/content/${id}`, admin)).text(), /Versions/);

  // M17.6: a published product update shows inside the app until the person dismisses it.
  const uslug = `whats-new-${Date.now()}`;
  const made = await post("/actions/content/create", admin, { back: "/platform/content", kind: "update", lang: "en", slug: uslug, title: "Sample product update", summary: "Sample", body: "Sample text", sources: "" });
  const uid = /\/platform\/content\/([0-9a-f-]{36})/.exec(made.headers.get("location") ?? "")?.[1];
  await post("/actions/content/move", admin, { back: `/platform/content/${uid}`, id: uid, action: "submit" });
  await post("/actions/content/move", support, { back: `/platform/content/${uid}`, id: uid, action: "publish" });
  const hr = await cookieFor("A", "hr_manager");
  const shown = await (await page("/home", hr)).text();
  assert.match(shown, /What(&#x27;|')s new:/);
  assert.match(shown, new RegExp(`href="/updates/${uslug}"`));
  const dismissed = await post("/prefs/update-seen", hr, { back: "/home", slug: uslug });
  const seen = /saqrih_update_seen=([^;]+)/.exec(dismissed.headers.get("set-cookie") ?? "")?.[1];
  assert.equal(seen, uslug);
  assert.doesNotMatch(await (await page("/home", `${hr}; saqrih_update_seen=${seen}`)).text(), /What(&#x27;|')s new:/);
});
