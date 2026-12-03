// M8 end-to-end tests: employee self-service on the production build, with a real API and database
// seeded with the demo extras (two linked self-service workers in company A).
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
const API_PORT = 3151;
const WEB_PORT = 3152;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = "saqrih_webtest5";
const SECRET = "web-test-only-secret-that-is-32-chars-long";
const QID = "0d0c0000-0000-7000-8000-000000000001";
const procs = [];
let s;

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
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
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed", "--demo"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed({ demo: true });
  const storage = mkdtempSync(join(tmpdir(), "saqrih-webtest5-"));
  const dbEnv = {
    DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
    DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
    DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
    STORAGE_DIR: storage,
    LOG_LEVEL: "silent",
  };
  procs.push(spawn(process.execPath, [join(root, "apps", "worker", "dist", "main.js")], { env: { ...process.env, NODE_ENV: "test", ...dbEnv, WORKER_POLL_MS: "300" }, stdio: "ignore" }));
  procs.push(
    spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], {
      env: {
        ...process.env,
        NODE_ENV: "test",
        PORT: String(API_PORT),
        DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
        DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
        DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
        STORAGE_DIR: storage,
        LOG_LEVEL: "silent",
        DEV_AUTH_ENABLED: "true",
        DEV_AUTH_SECRET: SECRET,
      },
      stdio: "ignore",
    }),
  );
  const webEnv = { ...process.env, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "" };
  delete webEnv.NODE_ENV;
  procs.push(spawn(process.execPath, [join(here, "..", "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], { cwd: join(here, ".."), env: webEnv, stdio: "ignore" }));
  await waitFor(`${API}/health`);
  await waitFor(`${WEB}/sign-in`);
});

after(() => {
  for (const p of procs) p.kill();
});

const org = (k) => s.orgs.find((o) => o.key === k).id;
const userOf = (k, role, nth = 0) => s.users.filter((u) => u.orgKey === k && u.roleKey === role)[nth];
async function cookieOf(userId, orgId) {
  const r = await fetch(`${API}/dev/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId, orgId, mfa: true }) });
  return `saqrih_session=${(await r.json()).token}`;
}
const worker = (nth = 0) => cookieOf(userOf("A", "employee_self", nth).id, org("A"));
const hr = () => cookieOf(userOf("A", "hr_manager").id, org("A"));
const html = async (path, cookie) => {
  const r = await fetch(`${WEB}${path}`, { headers: { cookie }, redirect: "manual" });
  return { status: r.status, body: await r.text(), location: r.headers.get("location") ?? "" };
};
const post = (path, cookie, fields) =>
  fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, origin: WEB, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
// Once, so a run that crosses midnight in Qatar keeps its dates.
const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const inDays = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let docId = "";

test("a worker lands on their own documents; the menu offers nothing else; company pages are denied", async () => {
  const c = await worker();
  assert.equal((await html("/home", c)).location, "/my");
  const my = await html("/my", c);
  const link = s.selfLinks[0];
  const e = s.employees.find((x) => x.id === link.employeeId);
  assert.ok(my.body.includes(e.fullName) && my.body.includes(e.staffNo));
  const nav = my.body.match(/<nav[^>]*>(.*?)<\/nav>/s)[1];
  assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ["/my", "/notifications", "/tools"]);
  for (const p of ["/employees", "/documents", "/settings/members", "/renewals"]) {
    const r = await html(p, c);
    assert.ok(r.body.includes("You do not have permission") || r.status === 404, `${p}: ${r.status}`);
    const other = s.employees.find((x) => x.id === s.selfLinks[1].employeeId);
    assert.ok(!r.body.includes(other.fullName), `${p} leaks another employee`);
  }
});

test("a worker reports a renewal with the form; a too-early date gets a readable error; HR sees it and accepts", async () => {
  // HR gives the worker a document that is about to expire.
  const created = await fetch(`${API}/orgs/${org("A")}/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${(await hr()).split("=")[1]}`, "content-type": "application/json" },
    body: JSON.stringify({ typeId: QID, employeeId: s.selfLinks[0].employeeId, expiresOn: inDays(10) }),
  });
  docId = (await created.json()).id;
  const c = await worker();
  assert.ok((await html("/my", c)).body.includes("I have renewed it"));
  const early = await post("/actions/self/renew", c, { documentId: docId, newExpiresOn: inDays(5), back: "/my" });
  assert.match(early.headers.get("location"), /error=not_later/);
  assert.ok((await html("/my?error=not_later", c)).body.includes("The new expiry date must be after the current one and after today."));
  const ok = await post("/actions/self/renew", c, { documentId: docId, newExpiresOn: inDays(730), note: "Renewed at the service centre", back: "/my" });
  assert.equal(ok.headers.get("location"), "/my?flash=saved");
  assert.ok((await html("/my", c)).body.includes(`Waiting for HR to check: new expiry ${inDays(730)}`));

  const h = await hr();
  const list = await html("/renewals", h);
  assert.ok(list.body.includes("Renewed at the service centre"));
  const id = list.body.match(/name="id" value="([0-9a-f-]{36})"/)[1];
  assert.equal((await post("/actions/renewals/accept", h, { id, back: "/renewals" })).headers.get("location"), "/renewals?flash=saved");
  assert.ok((await html(`/documents/${docId}`, h)).body.includes(inDays(730)), "the document has the new expiry");
  assert.ok((await html("/renewals", h)).body.includes("No renewal reports are waiting."));
  // The worker is told, and the HR manager was notified of the report.
  assert.ok((await html("/notifications", c)).body.includes(`it now expires ${inDays(730)}`));
  assert.ok((await html("/notifications", h)).body.includes("reported a renewed"));
  assert.ok((await html("/my", c)).body.includes(">Accepted<"));
});

test("HR rejects with a reason, which the worker sees; a reason is required", async () => {
  const c = await worker();
  await post("/actions/self/renew", c, { documentId: docId, newExpiresOn: inDays(1000), back: "/my" });
  const h = await hr();
  const id = (await html("/renewals", h)).body.match(/name="id" value="([0-9a-f-]{36})"/)[1];
  assert.match((await post("/actions/renewals/reject", h, { id, reason: "", back: "/renewals" })).headers.get("location"), /error=invalid_body/);
  await post("/actions/renewals/reject", h, { id, reason: "Please bring the new card to HR", back: "/renewals" });
  const my = await html("/my", c);
  assert.ok(my.body.includes("Please bring the new card to HR") && my.body.includes(">Not accepted<"));
  // The other worker sees none of this.
  const other = await html("/my", await worker(1));
  assert.ok(!other.body.includes("Please bring the new card to HR"));
});

test("HR invites an employee to self-service from the employee page", async () => {
  const h = await hr();
  const target = s.employees.filter((x) => x.orgId === org("A"))[5];
  const before = await html(`/employees/${target.id}`, h);
  assert.ok(before.body.includes("Not invited") && before.body.includes("Invite to self-service"));
  const r = await post("/actions/employees/selfService", h, { id: target.id, email: "invited.worker@sample.test", back: `/employees/${target.id}` });
  assert.equal(r.headers.get("location"), `/employees/${target.id}?flash=saved`);
  assert.ok((await html(`/employees/${target.id}`, h)).body.includes("Invited (invited.worker@sample.test)"));
  const linked = await html(`/employees/${s.selfLinks[0].employeeId}`, h);
  assert.ok(linked.body.includes("Active (") && !linked.body.includes("Invite to self-service"));
});

test("M8.1: the worker reports a renewal with a photo or PDF; it is scanned, HR opens it, accepts, and it joins the document", async () => {
  const PDF = Buffer.from("%PDF-1.4\n% synthetic renewed passport\nSAMPLE-ONLY\n%%EOF\n");
  const h = await hr();
  // A second document for the worker, expiring soon.
  const created = await fetch(`${API}/orgs/${org("A")}/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${h.split("=")[1]}`, "content-type": "application/json" },
    body: JSON.stringify({ typeId: "0d0c0000-0000-7000-8000-000000000002", employeeId: s.selfLinks[0].employeeId, expiresOn: inDays(12) }),
  });
  const doc = (await created.json()).id;
  const c = await worker();
  const my = await html("/my", c);
  assert.ok(my.body.includes("Photo or PDF of the new document (optional)"), "the report form offers a file");
  assert.match(my.body, /<form[^>]*action="\/actions\/self\/renew"[^>]*>/i);
  assert.match(my.body.match(/<form[^>]*action="\/actions\/self\/renew"[^>]*>/i)[0], /enctype="multipart\/form-data"/i, "files need a multipart form");
  const fd = new FormData();
  for (const [k, v] of Object.entries({ back: "/my", documentId: doc, newExpiresOn: inDays(3650) })) fd.append(k, v);
  fd.append("file", new Blob([PDF], { type: "application/pdf" }), "new-passport.pdf");
  const r = await fetch(`${WEB}/actions/self/renew`, { method: "POST", redirect: "manual", headers: { cookie: c, origin: WEB }, body: fd });
  assert.equal(r.headers.get("location"), "/my?flash=saved");
  // Wait for the worker's scan.
  let page = "";
  for (let i = 0; i < 60; i++) {
    page = (await html("/renewals", h)).body;
    if (page.includes("View the file")) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  const m = page.match(new RegExp(`href="/files/${doc}/([0-9a-f-]{36})"`));
  assert.ok(m, "HR sees a link to the clean file");
  const file = await fetch(`${WEB}/files/${doc}/${m[1]}`, { headers: { cookie: h } });
  assert.equal(file.status, 200);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(PDF), "the exact bytes the worker sent");
  assert.ok((await html("/my", c)).body.includes("File attached."));
  // Accept: the document now lists the file.
  const id = page.match(new RegExp(`name="id" value="([0-9a-f-]{36})"(?:(?!</li>).)*/files/${doc}/`, "s"))?.[1] ?? page.match(/name="id" value="([0-9a-f-]{36})"/)[1];
  assert.equal((await post("/actions/renewals/accept", h, { id, back: "/renewals" })).headers.get("location"), "/renewals?flash=saved");
  assert.ok((await html(`/documents/${doc}`, h)).body.includes(`/files/${doc}/${m[1]}`), "the accepted file is one of the document's attachments");
});

test("M8.2: a worker turns renewal emails off on the notifications page; the form shows what is saved", async () => {
  const c = await worker();
  const page = await html("/notifications", c);
  assert.ok(page.body.includes("Email me about"));
  assert.equal((page.body.match(/type="checkbox"[^>]*checked/g) ?? []).length, 3, "every email is on by default");
  const r = await post("/actions/notifications/preferences", c, { emailDocumentExpiry: "true", emailCaseUpdates: "true", back: "/notifications" });
  assert.equal(r.headers.get("location"), "/notifications?flash=saved");
  const after = (await html("/notifications", c)).body;
  const box = (k) => after.match(new RegExp(`<input[^>]*name="${k}"[^>]*>`))[0];
  assert.ok(!box("emailRenewals").includes("checked"));
  assert.ok(box("emailDocumentExpiry").includes("checked") && box("emailCaseUpdates").includes("checked"));
  const api = await fetch(`${API}/orgs/${org("A")}/notifications/preferences`, { headers: { Authorization: `Bearer ${c.split("=")[1]}` } });
  assert.deepEqual(await api.json(), { emailDocumentExpiry: true, emailCaseUpdates: true, emailRenewals: false });
  await post("/actions/notifications/preferences", c, { emailDocumentExpiry: "true", emailCaseUpdates: "true", emailRenewals: "true", back: "/notifications" });
});

test("accessibility: axe finds no violations on the worker and HR self-service pages", async () => {
  const { JSDOM } = await import("jsdom");
  const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const c = await worker();
  const h = await hr();
  for (const [p, cookie] of [["/my", c], ["/notifications", c], ["/renewals", h], [`/employees/${s.selfLinks[0].employeeId}`, h], ["/notifications", h]]) {
    const { body } = await html(p, cookie);
    const dom = new JSDOM(body, { runScripts: "outside-only", pretendToBeVisual: true });
    dom.window.eval(axeSource);
    const result = await dom.window.axe.run(dom.window.document, { rules: { "color-contrast": { enabled: false } } });
    assert.deepEqual([p, Array.from(result.violations, (v) => `${v.id} (${v.nodes.length})`)], [p, []]);
    dom.window.close();
  }
});
